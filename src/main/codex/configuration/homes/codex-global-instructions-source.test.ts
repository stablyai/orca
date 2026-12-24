import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join } from 'node:path'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import { syncSystemCodexResourcesIntoManagedHome } from './codex-home-paths'

let fakeHomeDir: string
let userDataDir: string
let previousUserDataPath: string | undefined

beforeEach(() => {
  vi.stubEnv('CODEX_HOME', undefined)
  vi.stubEnv('ORCA_CODEX_HOME', undefined)
  fakeHomeDir = mkdtempSync(join(tmpdir(), 'orca-codex-instructions-home-'))
  userDataDir = mkdtempSync(join(tmpdir(), 'orca-codex-instructions-user-data-'))
  previousUserDataPath = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = userDataDir
  homedirMock.mockReturnValue(fakeHomeDir)
  mkdirSync(join(fakeHomeDir, '.codex'), { recursive: true })
  writeFileSync(join(fakeHomeDir, '.codex', 'AGENTS.md'), 'default instructions\n')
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

it.each([
  {
    name: 'host account storage without a marker',
    marked: false,
    sourceHome: () => join(userDataDir, 'codex-accounts', 'account-a', 'home')
  },
  {
    name: 'WSL account storage without a marker',
    marked: false,
    sourceHome: () =>
      join(fakeHomeDir, '.local', 'share', 'orca', 'codex-accounts', 'account-a', 'home')
  },
  {
    name: 'a relocated account home with a marker',
    marked: true,
    sourceHome: () => join(userDataDir, 'relocated-account-a')
  }
])('never copies instructions from $name into another account', ({ marked, sourceHome }) => {
  const source = sourceHome()
  const targetAccount = join(userDataDir, 'codex-accounts', 'account-b', 'home')
  mkdirSync(source, { recursive: true })
  writeFileSync(join(source, 'AGENTS.md'), 'private account A instructions\n')
  if (marked) {
    writeFileSync(join(source, '.orca-managed-home'), 'account-a\n')
  }
  vi.stubEnv('CODEX_HOME', source)

  syncSystemCodexResourcesIntoManagedHome(targetAccount)

  expect(readFileSync(join(targetAccount, 'AGENTS.md'), 'utf-8')).toBe('default instructions\n')
})

it('allows a linked global home but rejects a link into unmarked account storage', () => {
  const account = join(userDataDir, 'codex-accounts', 'b', 'home')
  const privateHome = join(userDataDir, 'codex-accounts', 'a', 'home')
  const globalHome = join(fakeHomeDir, 'global')
  mkdirSync(privateHome, { recursive: true })
  mkdirSync(globalHome)
  writeFileSync(join(privateHome, 'AGENTS.md'), 'private instructions\n')
  writeFileSync(join(globalHome, 'AGENTS.md'), 'shared instructions\n')
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  symlinkSync(globalHome, join(fakeHomeDir, 'shared-link'), linkType)
  symlinkSync(privateHome, join(fakeHomeDir, 'private-link'), linkType)

  vi.stubEnv('CODEX_HOME', join(fakeHomeDir, 'shared-link'))
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(join(account, 'AGENTS.md'), 'utf8')).toBe('shared instructions\n')

  vi.stubEnv('CODEX_HOME', join(fakeHomeDir, 'private-link'))
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(join(account, 'AGENTS.md'), 'utf8')).toBe('default instructions\n')
})

it('refreshes Orca-owned instruction copies when the configured home changes and keeps account-owned files', () => {
  const customHome = join(userDataDir, 'codex-accounts-backup')
  const account = join(userDataDir, 'account')
  const ownAccount = join(userDataDir, 'own-account')
  mkdirSync(customHome)
  mkdirSync(ownAccount)
  writeFileSync(join(customHome, 'AGENTS.md'), 'shared workflow\n')
  writeFileSync(join(ownAccount, 'AGENTS.md'), 'account instructions\n')
  syncSystemCodexResourcesIntoManagedHome(account)

  vi.stubEnv('CODEX_HOME', customHome)
  syncSystemCodexResourcesIntoManagedHome(account)
  syncSystemCodexResourcesIntoManagedHome(ownAccount)
  expect(readFileSync(join(account, 'AGENTS.md'), 'utf-8')).toBe('shared workflow\n')
  expect(readFileSync(join(ownAccount, 'AGENTS.md'), 'utf-8')).toBe('account instructions\n')

  writeFileSync(join(customHome, 'AGENTS.md'), 'updated workflow\n')
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(join(account, 'AGENTS.md'), 'utf-8')).toBe('updated workflow\n')

  vi.stubEnv('CODEX_HOME', undefined)
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(join(account, 'AGENTS.md'), 'utf-8')).toBe('default instructions\n')
})
