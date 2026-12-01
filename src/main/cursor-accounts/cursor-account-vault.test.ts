import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createCursorAccountVault } from './cursor-account-vault'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

it('stores the login only as ciphertext', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cursor-vault-'))
  directories.push(directory)
  const path = join(directory, 'cursor-account-vault.json')
  const token = 'cursor-test-token-not-a-real-login'
  const vault = createCursorAccountVault({
    path,
    seal: async (plain) => plain.split('').toReversed().join(''),
    open: async (sealed) => sealed.split('').toReversed().join(''),
    readFile: async (file) => {
      try {
        return await readFile(file, 'utf8')
      } catch {
        return null
      }
    },
    writeFile: (file, contents) => writeFile(file, contents, 'utf8')
  })
  await vault.write({
    version: 1,
    accounts: [
      {
        id: 'cursor-test-user',
        email: 'saved@example.com',
        displayName: null,
        quotaHeld: false,
        session: { accessToken: token, refreshToken: null, apiKey: null, authInfo: null }
      }
    ]
  })
  const stored = await readFile(path, 'utf8')
  expect(stored).not.toContain(token)
  const read = await vault.read()
  expect(read.accounts[0]?.session?.accessToken).toBe(token)
})

it('refuses a vault it cannot open instead of returning an empty list', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cursor-vault-'))
  directories.push(directory)
  const path = join(directory, 'cursor-account-vault.json')
  await writeFile(path, 'not-a-sealed-vault', 'utf8')
  const vault = createCursorAccountVault({
    path,
    seal: async (plain) => plain,
    open: async () => {
      throw new Error('decrypt failed')
    },
    readFile: (file) => readFile(file, 'utf8'),
    writeFile: (file, contents) => writeFile(file, contents, 'utf8')
  })
  await expect(vault.read()).rejects.toThrow('Saved Cursor accounts could not be read.')
  expect(await readFile(path, 'utf8')).toBe('not-a-sealed-vault')
})
