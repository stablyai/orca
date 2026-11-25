import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeFs from 'node:fs'
import type * as NodeOs from 'node:os'
import { join } from 'node:path'

const { homedirMock, fsMockState } = vi.hoisted(() => ({
  homedirMock: vi.fn<() => string>(),
  fsMockState: { failSymlink: false }
}))

vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof NodeFs>('node:fs')
  return {
    ...actual,
    symlinkSync: (...args: Parameters<typeof actual.symlinkSync>) => {
      if (fsMockState.failSymlink) {
        throw new Error('symlink disabled for test')
      }
      return actual.symlinkSync(...args)
    }
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => userDataDir }
}))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { syncSystemCodexResourcesIntoManagedHome } from './codex-home-paths'

let fakeHomeDir: string
let userDataDir: string
let previousUserDataPath: string | undefined

function systemInstructionsPath(): string {
  return join(fakeHomeDir, '.codex', 'AGENTS.md')
}

beforeEach(() => {
  vi.stubEnv('CODEX_HOME', undefined)
  vi.stubEnv('ORCA_CODEX_HOME', undefined)
  fsMockState.failSymlink = false
  fakeHomeDir = mkdtempSync(join(tmpdir(), 'orca-codex-instructions-home-'))
  userDataDir = mkdtempSync(join(tmpdir(), 'orca-codex-instructions-user-data-'))
  previousUserDataPath = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = userDataDir
  homedirMock.mockReturnValue(fakeHomeDir)
  mkdirSync(join(fakeHomeDir, '.codex'), { recursive: true })
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(fakeHomeDir, { recursive: true, force: true })
  rmSync(userDataDir, { recursive: true, force: true })
  if (previousUserDataPath === undefined) {
    delete process.env.ORCA_USER_DATA_PATH
  } else {
    process.env.ORCA_USER_DATA_PATH = previousUserDataPath
  }
})

it.each(['host', 'wsl'])('rejects a %s account home without an ownership marker', (runtime) => {
  const accountsRoot =
    runtime === 'host'
      ? join(userDataDir, 'codex-accounts')
      : join(fakeHomeDir, '.local', 'share', 'orca', 'codex-accounts')
  const sourceAccount = join(accountsRoot, 'account-a', 'home')
  const targetAccount = join(userDataDir, 'codex-accounts', 'account-b', 'home')
  mkdirSync(sourceAccount, { recursive: true })
  writeFileSync(join(sourceAccount, 'AGENTS.md'), 'private account A instructions\n')
  writeFileSync(systemInstructionsPath(), 'global instructions\n')
  vi.stubEnv('CODEX_HOME', sourceAccount)

  syncSystemCodexResourcesIntoManagedHome(targetAccount)

  expect(readFileSync(join(targetAccount, 'AGENTS.md'), 'utf-8')).toBe('global instructions\n')
})

it('rejects relocated managed homes using their ownership marker', () => {
  const sourceAccount = join(userDataDir, 'relocated-account-a')
  const targetAccount = join(userDataDir, 'codex-accounts', 'account-b', 'home')
  mkdirSync(sourceAccount, { recursive: true })
  writeFileSync(join(sourceAccount, '.orca-managed-home'), 'account-a\n')
  writeFileSync(join(sourceAccount, 'AGENTS.md'), 'private account A instructions\n')
  writeFileSync(systemInstructionsPath(), 'global instructions\n')
  vi.stubEnv('CODEX_HOME', sourceAccount)

  syncSystemCodexResourcesIntoManagedHome(targetAccount)

  expect(readFileSync(join(targetAccount, 'AGENTS.md'), 'utf-8')).toBe('global instructions\n')
})

it('mirrors custom-home instructions into accounts without importing another account home', () => {
  const customHome = join(userDataDir, 'codex-accounts-backup')
  const firstAccount = join(userDataDir, 'first-account')
  const secondAccount = join(userDataDir, 'second-account')
  const localAccount = join(userDataDir, 'local-account')
  mkdirSync(customHome)
  mkdirSync(localAccount)
  writeFileSync(systemInstructionsPath(), 'default instructions\n')
  writeFileSync(join(customHome, 'AGENTS.md'), 'shared project workflow\n')
  writeFileSync(join(localAccount, 'AGENTS.md'), 'account instructions\n')
  // Exercise Windows installations where file symlinks are unavailable.
  fsMockState.failSymlink = true
  syncSystemCodexResourcesIntoManagedHome(firstAccount)

  vi.stubEnv('CODEX_HOME', customHome)
  syncSystemCodexResourcesIntoManagedHome(firstAccount)
  syncSystemCodexResourcesIntoManagedHome(secondAccount)
  syncSystemCodexResourcesIntoManagedHome(localAccount)

  expect(readFileSync(join(firstAccount, 'AGENTS.md'), 'utf-8')).toBe('shared project workflow\n')
  expect(readFileSync(join(secondAccount, 'AGENTS.md'), 'utf-8')).toBe('shared project workflow\n')
  expect(readFileSync(join(localAccount, 'AGENTS.md'), 'utf-8')).toBe('account instructions\n')

  writeFileSync(join(customHome, 'AGENTS.md'), 'updated project workflow\n')
  syncSystemCodexResourcesIntoManagedHome(firstAccount)
  expect(readFileSync(join(firstAccount, 'AGENTS.md'), 'utf-8')).toBe('updated project workflow\n')

  vi.stubEnv('CODEX_HOME', undefined)
  syncSystemCodexResourcesIntoManagedHome(secondAccount)
  expect(readFileSync(join(secondAccount, 'AGENTS.md'), 'utf-8')).toBe('default instructions\n')

  vi.stubEnv('CODEX_HOME', firstAccount)
  vi.stubEnv('ORCA_CODEX_HOME', firstAccount)
  const newAccount = join(userDataDir, 'new-account')
  syncSystemCodexResourcesIntoManagedHome(newAccount)
  expect(readFileSync(join(newAccount, 'AGENTS.md'), 'utf-8')).toBe('default instructions\n')
})
