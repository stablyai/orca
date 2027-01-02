import { createCipheriv } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import SyncDatabase from '../sqlite/sync-database'
import { readChromiumBrowserPasswords } from './browser-password-chromium-import'

const KEY = Buffer.alloc(16, 7)
const LOGIN = 'https://shop.example/login'
const SIGNUP = 'https://shop.example/signup'
// Chrome timestamps: microseconds since 1601.
const CREATED = 13_200_000_000_000_000n
const EARLIER = 13_300_000_000_000_000n
// One microsecond apart: comparing in milliseconds would call it a tie.
const LATER = EARLIER + 1n

type Login = [url: string, username: string, password: Buffer, modified: bigint]

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-chromium-passwords-test-'))
  mkdirSync(join(root, 'Default'))
})

afterEach(() => removeTreeSync(root))

function readable(password: string): Buffer {
  const cipher = createCipheriv('aes-128-cbc', KEY, Buffer.alloc(16, ' '))
  return Buffer.concat([Buffer.from('v10'), cipher.update(password), cipher.final()])
}

function writeLogins(fileName: string, logins: Login[]): void {
  const database = new SyncDatabase(join(root, 'Default', fileName))
  try {
    database.exec(
      'CREATE TABLE logins (origin_url TEXT, username_value TEXT, password_value BLOB, date_created INTEGER, date_password_modified INTEGER)'
    )
    const insert = database.prepare('INSERT INTO logins VALUES (?, ?, ?, ?, ?)')
    for (const [url, username, password, modified] of logins) {
      insert.run(url, username, password, CREATED, modified)
    }
  } finally {
    database.close()
  }
}

async function importedPasswords(): Promise<{ passwords: string[][]; undecryptable: number }> {
  const read = await readChromiumBrowserPasswords({
    browserFamily: 'chrome',
    profileDirectory: 'Default',
    rootPath: root,
    getKey: async () => ({ mode: 'aes-128-cbc', keysByVersion: { v10: KEY } })
  })
  if (!read.ok) {
    throw new Error(read.reason)
  }
  return {
    passwords: read.rows.map((row) => [row.username, row.password]),
    undecryptable: read.undecryptable
  }
}

it('keeps the most recently changed password across stores and paths of one site', async () => {
  writeLogins('Login Data', [
    [LOGIN, 'across-stores', readable('OLD'), EARLIER],
    [LOGIN, 'across-paths', readable('OLD'), EARLIER],
    [SIGNUP, 'across-paths', readable('NEW'), LATER]
  ])
  writeLogins('Login Data For Account', [[LOGIN, 'across-stores', readable('NEW'), LATER]])

  expect(await importedPasswords()).toEqual({
    passwords: [
      ['across-stores', 'NEW'],
      ['across-paths', 'NEW']
    ],
    undecryptable: 0
  })
})

it('does not import an older password in place of a newer one it cannot decrypt', async () => {
  const appBound = Buffer.concat([Buffer.from('v20'), Buffer.alloc(32, 1)])
  writeLogins('Login Data', [
    [LOGIN, 'newest-locked', readable('OLD'), EARLIER],
    [LOGIN, 'oldest-locked', appBound, EARLIER]
  ])
  writeLogins('Login Data For Account', [
    [LOGIN, 'newest-locked', appBound, LATER],
    [LOGIN, 'oldest-locked', readable('NEW'), LATER]
  ])

  expect(await importedPasswords()).toEqual({
    passwords: [['oldest-locked', 'NEW']],
    undecryptable: 2
  })
})
