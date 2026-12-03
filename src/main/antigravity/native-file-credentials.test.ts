import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AntigravityAccountService } from './native-account-service'
import type { AntigravityAccountStore, AntigravityAccountVault } from './native-account-store'
import { credential } from './native-account-test-fixtures'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { createAntigravityFileCredentialBackend } from './native-file-credentials'

const CONFLICT =
  'The native Antigravity credential changed during selection; refresh before retrying.'
const STANDALONE = credential('standalone-agy')

type RecoveryWatch = {
  onTempOpen: ((tempPath: string) => void) | null
  onPrevRename: ((prevPath: string) => void) | null
  modes: number[]
}

const race = vi.hoisted((): RecoveryWatch => ({
  onTempOpen: null,
  onPrevRename: null,
  modes: []
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  return {
    ...actual,
    open: async (
      path: Parameters<typeof actual.open>[0],
      flags: Parameters<typeof actual.open>[1],
      mode?: Parameters<typeof actual.open>[2]
    ) => {
      if (typeof path === 'string' && path.endsWith('.tmp')) {
        race.onTempOpen?.(path)
      }
      const handle = await actual.open(path, flags, mode)
      if (typeof path === 'string' && path.endsWith('.tmp')) {
        race.modes.push((await handle.stat()).mode & 0o777)
      }
      return handle
    },
    rename: async (
      from: Parameters<typeof actual.rename>[0],
      to: Parameters<typeof actual.rename>[1]
    ) => {
      await actual.rename(from, to)
      if (typeof to === 'string' && to.endsWith('.prev')) {
        race.modes.push((await actual.stat(to)).mode & 0o777)
        race.onPrevRename?.(to)
      }
    }
  }
})

const dirs: string[] = []

beforeEach(() => {
  race.onTempOpen = null
  race.onPrevRename = null
  race.modes.splice(0)
})

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tokenFile(): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'agy-token-'))
  dirs.push(dir)
  return { dir, path: join(dir, 'antigravity-oauth-token') }
}

function publishStandalone(tokenPath: string): void {
  const staged = `${tokenPath}.agy`
  writeFileSync(staged, STANDALONE, { mode: 0o600 })
  renameSync(staged, tokenPath)
}

function recoveryNames(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.endsWith('.tmp') || name.endsWith('.prev'))
}

function expectStandalonePreserved(dir: string, tokenPath: string, error: unknown): void {
  expect(readFileSync(tokenPath, 'utf8')).toBe(STANDALONE)
  expect(statSync(tokenPath).mode & 0o777).toBe(0o600)
  expect(error).toEqual(new Error(CONFLICT))
  expect(recoveryNames(dir)).toEqual([])
}

function memoryStore(seed: AntigravityAccountVault): {
  store: AntigravityAccountStore
  vault: () => AntigravityAccountVault
} {
  let current = structuredClone(seed)
  return {
    store: {
      read: async () => structuredClone(current),
      write: async (next) => {
        current = structuredClone(next)
      }
    },
    vault: () => structuredClone(current)
  }
}

describe.skipIf(process.platform === 'win32')('manual Antigravity token-file selection', () => {
  it('preserves a standalone agy login that replaces the token file during a manual switch', async () => {
    const { dir, path } = tokenFile()
    const expected = credential('current')
    writeFileSync(path, expected, { mode: 0o600 })
    let seen = 0
    const backend = createAntigravityFileCredentialBackend(path, (contents) => {
      const parsed = parseAntigravityNativeCredential(contents)
      if (contents === expected) {
        seen += 1
        if (seen === 1) {
          publishStandalone(path)
        }
      }
      return parsed
    })

    const error = await backend
      .write(credential('chosen'), expected)
      .catch((reason: unknown) => reason)

    expectStandalonePreserved(dir, path, error)
    expect(race.modes).toEqual([0o600, 0o600])
  })

  it('preserves a standalone agy login created while a manual switch publishes the first token file', async () => {
    const { dir, path } = tokenFile()
    const backend = createAntigravityFileCredentialBackend(path, (contents) => {
      race.onTempOpen = () => {
        race.onTempOpen = null
        publishStandalone(path)
      }
      return parseAntigravityNativeCredential(contents)
    })

    const error = await backend.write(credential('chosen'), null).catch((reason: unknown) => reason)

    expectStandalonePreserved(dir, path, error)
    expect(race.modes).toEqual([0o600])
  })

  it('does not select a saved account when a standalone agy login replaces the token file mid-switch', async () => {
    const { dir, path } = tokenFile()
    const expected = credential('current')
    writeFileSync(path, expected, { mode: 0o600 })
    const seed: AntigravityAccountVault = {
      selectedAccountId: 'current',
      accounts: [account('current'), account('chosen')]
    }
    const stored = memoryStore(seed)
    let seen = 0
    const backend = createAntigravityFileCredentialBackend(path, (contents) => {
      const parsed = parseAntigravityNativeCredential(contents)
      if (contents === expected) {
        seen += 1
        // reconcile reads the file once before write() reads it again.
        if (seen === 2) {
          publishStandalone(path)
        }
      }
      return parsed
    })
    const service = new AntigravityAccountService(
      stored.store,
      backend,
      () => 1,
      async () => {
        throw new Error('offline')
      }
    )
    const switched = vi.fn()

    const error = await service.selectAccount('chosen', switched).catch((reason: unknown) => reason)

    expectStandalonePreserved(dir, path, error)
    expect(race.modes).toEqual([0o600, 0o600])
    expect(switched.mock.calls).toEqual([])
    expect(stored.vault()).toEqual(seed)
    expect(await service.readCurrentAccount()).toMatchObject({
      selectedAccountId: 'current',
      currentAccount: { subject: 'standalone-agy' }
    })
    expect(await service.listAccounts()).toMatchObject({
      selectedAccountId: 'current',
      currentAccount: { subject: 'standalone-agy' }
    })
  })

  it('does not select a saved account when a standalone agy login appears while the token file was absent', async () => {
    const { dir, path } = tokenFile()
    const seed: AntigravityAccountVault = {
      selectedAccountId: null,
      accounts: [account('chosen')]
    }
    const stored = memoryStore(seed)
    const backend = createAntigravityFileCredentialBackend(path, (contents) => {
      race.onTempOpen = () => {
        race.onTempOpen = null
        publishStandalone(path)
      }
      return parseAntigravityNativeCredential(contents)
    })
    const service = new AntigravityAccountService(
      stored.store,
      backend,
      () => 1,
      async () => {
        throw new Error('offline')
      }
    )
    const switched = vi.fn()

    const error = await service.selectAccount('chosen', switched).catch((reason: unknown) => reason)

    expectStandalonePreserved(dir, path, error)
    expect(race.modes).toEqual([0o600])
    expect(switched.mock.calls).toEqual([])
    expect(stored.vault()).toEqual(seed)
    expect(await service.readCurrentAccount()).toMatchObject({
      selectedAccountId: null,
      currentAccount: { subject: 'standalone-agy' }
    })
    expect(await service.listAccounts()).toMatchObject({
      selectedAccountId: null,
      currentAccount: { subject: 'standalone-agy' }
    })
  })

  it('preserves a standalone agy login published after displacing the expected token file', async () => {
    const { dir, path } = tokenFile()
    const expected = credential('current')
    writeFileSync(path, expected, { mode: 0o600 })
    const backend = createAntigravityFileCredentialBackend(path)
    race.onPrevRename = () => {
      race.onPrevRename = null
      publishStandalone(path)
    }

    const error = await backend
      .write(credential('chosen'), expected)
      .catch((reason: unknown) => reason)

    expectStandalonePreserved(dir, path, error)
    expect(race.modes).toEqual([0o600, 0o600])
  })

  it('publishes manual switches privately when no standalone login races', async () => {
    const { dir, path } = tokenFile()
    const first = credential('current')
    const second = credential('chosen')
    const backend = createAntigravityFileCredentialBackend(path)

    await backend.write(first, null)
    expect(readFileSync(path, 'utf8')).toBe(first)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(recoveryNames(dir)).toEqual([])

    await backend.write(second, first)
    expect(readFileSync(path, 'utf8')).toBe(second)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(recoveryNames(dir)).toEqual([])
    expect(race.modes).toEqual([0o600, 0o600, 0o600])
  })
})

function account(subject: string) {
  return {
    id: subject,
    email: `${subject}@example.invalid`,
    subject,
    authMethod: 'consumer',
    credentials: credential(subject),
    createdAt: 1,
    updatedAt: 1
  }
}
