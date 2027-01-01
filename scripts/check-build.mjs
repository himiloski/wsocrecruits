import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function check(directory) {
  for (const file of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, file.name);
    if (file.isDirectory()) check(path);
    else if (file.isFile()) {
      const content = readFileSync(path).toString('latin1');
      if (/api\.airtable\.com|AIRTABLE_TOKEN|\bpat[a-zA-Z0-9]{14,20}\.[0-9a-fA-F]{50,}/.test(content)) {
        throw new Error('Blocked public release. Remove private Airtable configuration from ' + path);
      }
    }
  }
}

check('build');
