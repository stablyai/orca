import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { countProfilePasswords } from './browser-cookie-source-sites'

it('counts eligible passwords when Chromium login columns are optional', () => {
  const cache = join(homedir(), '.cache')
  mkdirSync(cache, { recursive: true })
  const directory = mkdtempSync(join(cache, 'orca-password-preview-'))
  try {
    const local = new DatabaseSync(join(directory, 'Login Data'))
    try {
      local.exec(`CREATE TABLE logins (origin_url TEXT, username_value TEXT, password_value BLOB);
        INSERT INTO logins VALUES ('https://example.com', 'alice', X'656E63727970746564');
        INSERT INTO logins VALUES ('https://empty.example', 'alice', X'');
        INSERT INTO logins VALUES ('https://text.example', 'alice', 'password');`)
    } finally {
      local.close()
    }

    const account = new DatabaseSync(join(directory, 'Login Data For Account'))
    try {
      account.exec(`CREATE TABLE logins (origin_url TEXT, username_value TEXT, password_value BLOB, blacklisted_by_user INTEGER, scheme INTEGER);
        INSERT INTO logins VALUES ('https://valid.example', 'bob', X'01', 0, 0);
        INSERT INTO logins VALUES ('https://blocked.example', 'bob', X'01', 1, 0);
        INSERT INTO logins VALUES ('https://auth.example', 'bob', X'01', 0, 1);`)
    } finally {
      account.close()
    }

    expect(countProfilePasswords(directory)).toBe(2)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
