import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join } from 'node:path'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

import {
  syncCodexGlobalInstructionsIntoManagedHome,
  syncSystemCodexResourcesIntoManagedHome
} from './codex-home-paths'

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

it.skipIf(process.platform === 'win32')(
  'rejects an instructions file linked into an account, directly or through its link',
  () => {
    const account = join(userDataDir, 'codex-accounts', 'b', 'home')
    const privateHome = join(userDataDir, 'relocated-account-a')
    const customHome = join(fakeHomeDir, 'custom')
    const customFile = join(customHome, 'AGENTS.md')
    mkdirSync(privateHome)
    mkdirSync(customHome)
    writeFileSync(join(privateHome, '.orca-managed-home'), 'account-a\n')
    writeFileSync(join(privateHome, 'AGENTS.md'), 'private instructions\n')
    symlinkSync(join(privateHome, 'AGENTS.md'), customFile)
    vi.stubEnv('CODEX_HOME', customHome)
    syncSystemCodexResourcesIntoManagedHome(account)
    expect(readFileSync(join(account, 'AGENTS.md'), 'utf8')).toBe('default instructions\n')

    rmSync(customFile)
    symlinkSync(join(account, 'AGENTS.md'), customFile)
    syncSystemCodexResourcesIntoManagedHome(account)
    expect(readFileSync(customFile, 'utf8')).toBe('default instructions\n')
  }
)

it('refreshes Orca-owned instructions when the configured home changes and keeps account-owned files', () => {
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

it('keeps edits made through an account and a file that replaced the link', () => {
  const customHome = join(fakeHomeDir, 'custom')
  const source = join(customHome, 'AGENTS.md')
  const account = join(userDataDir, 'account')
  const target = join(account, 'AGENTS.md')
  mkdirSync(customHome)
  writeFileSync(source, 'custom\n')
  vi.stubEnv('CODEX_HOME', customHome)
  syncSystemCodexResourcesIntoManagedHome(account)
  // Windows without the file symlink privilege falls back to a copy.
  if (process.platform === 'win32' && !lstatSync(target).isSymbolicLink()) {
    return
  }

  appendFileSync(target, 'edit one\n')
  syncSystemCodexResourcesIntoManagedHome(account)
  appendFileSync(target, 'edit two\n')
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(target, 'utf-8')).toBe('custom\nedit one\nedit two\n')
  expect(readFileSync(source, 'utf-8')).toBe('custom\nedit one\nedit two\n')

  rmSync(target)
  writeFileSync(target, 'account instructions\n')
  syncSystemCodexResourcesIntoManagedHome(account)
  vi.stubEnv('CODEX_HOME', undefined)
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(target, 'utf-8')).toBe('account instructions\n')
})

it('uses the default instructions while the configured home has none', () => {
  const customHome = join(fakeHomeDir, 'custom')
  const account = join(userDataDir, 'account')
  mkdirSync(customHome)
  vi.stubEnv('CODEX_HOME', customHome)
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(join(account, 'AGENTS.md'), 'utf-8')).toBe('default instructions\n')

  writeFileSync(join(customHome, 'AGENTS.md'), 'custom\n')
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(join(account, 'AGENTS.md'), 'utf-8')).toBe('custom\n')

  rmSync(join(customHome, 'AGENTS.md'))
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(join(account, 'AGENTS.md'), 'utf-8')).toBe('default instructions\n')
})

it('mirrors AGENTS.override.md from default or custom CODEX_HOME, cleans up removed mirrors, and keeps account files', () => {
  const defaultOverride = join(fakeHomeDir, '.codex', 'AGENTS.override.md')
  const customHome = join(fakeHomeDir, 'custom-override')
  const account = join(userDataDir, 'override-account')
  const ownAccount = join(userDataDir, 'own-override-account')
  mkdirSync(customHome)
  mkdirSync(ownAccount)
  writeFileSync(defaultOverride, 'default override v1\n')
  writeFileSync(join(ownAccount, 'AGENTS.override.md'), 'account override\n')

  syncSystemCodexResourcesIntoManagedHome(account)
  syncSystemCodexResourcesIntoManagedHome(ownAccount)
  expect(readFileSync(join(account, 'AGENTS.override.md'), 'utf-8')).toBe('default override v1\n')
  expect(readFileSync(join(ownAccount, 'AGENTS.override.md'), 'utf-8')).toBe('account override\n')

  writeFileSync(join(customHome, 'AGENTS.override.md'), 'custom override v2\n')
  vi.stubEnv('CODEX_HOME', customHome)
  syncSystemCodexResourcesIntoManagedHome(account)
  syncSystemCodexResourcesIntoManagedHome(ownAccount)
  expect(readFileSync(join(account, 'AGENTS.override.md'), 'utf-8')).toBe('custom override v2\n')
  expect(readFileSync(join(ownAccount, 'AGENTS.override.md'), 'utf-8')).toBe('account override\n')

  rmSync(join(customHome, 'AGENTS.override.md'))
  rmSync(defaultOverride)
  syncSystemCodexResourcesIntoManagedHome(account)
  syncSystemCodexResourcesIntoManagedHome(ownAccount)
  expect(() => lstatSync(join(account, 'AGENTS.override.md'))).toThrow()
  expect(readFileSync(join(ownAccount, 'AGENTS.override.md'), 'utf-8')).toBe('account override\n')
})

it('does not let the default home AGENTS.override.md hide a custom CODEX_HOME AGENTS.md', () => {
  const customHome = join(fakeHomeDir, 'custom')
  const account = join(userDataDir, 'account')
  const mirrored = join(account, 'AGENTS.override.md')
  mkdirSync(customHome)
  writeFileSync(join(fakeHomeDir, '.codex', 'AGENTS.override.md'), 'default override\n')
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(mirrored, 'utf-8')).toBe('default override\n')

  writeFileSync(join(customHome, 'AGENTS.md'), 'custom agents\n')
  vi.stubEnv('CODEX_HOME', customHome)
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(join(account, 'AGENTS.md'), 'utf-8')).toBe('custom agents\n')
  expect(existsSync(mirrored)).toBe(false)

  rmSync(join(customHome, 'AGENTS.md'))
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(join(account, 'AGENTS.md'), 'utf-8')).toBe('default instructions\n')
  expect(readFileSync(mirrored, 'utf-8')).toBe('default override\n')
})

it('treats a rejected custom AGENTS.override.md as absent when the custom AGENTS.md applies', () => {
  const customHome = join(fakeHomeDir, 'custom')
  const customOverride = join(customHome, 'AGENTS.override.md')
  const defaultOverride = join(fakeHomeDir, '.codex', 'AGENTS.override.md')
  const account = join(userDataDir, 'account')
  const mirrored = join(account, 'AGENTS.override.md')
  mkdirSync(customOverride, { recursive: true })
  writeFileSync(join(customHome, 'AGENTS.md'), 'custom agents\n')
  writeFileSync(defaultOverride, 'default override\n')
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(mirrored, 'utf-8')).toBe('default override\n')

  vi.stubEnv('CODEX_HOME', customHome)
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(join(account, 'AGENTS.md'), 'utf-8')).toBe('custom agents\n')
  expect(existsSync(mirrored)).toBe(false)

  if (process.platform === 'win32') {
    return
  }
  const privateHome = join(userDataDir, 'relocated-account-a')
  mkdirSync(privateHome)
  writeFileSync(join(privateHome, '.orca-managed-home'), 'account-a\n')
  writeFileSync(join(privateHome, 'AGENTS.override.md'), 'private override\n')
  rmSync(customOverride, { recursive: true })
  symlinkSync(join(privateHome, 'AGENTS.override.md'), customOverride)
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(existsSync(mirrored)).toBe(false)

  rmSync(customOverride)
  symlinkSync(defaultOverride, customOverride)
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(mirrored, 'utf-8')).toBe('default override\n')
})

it('does not let a mirrored AGENTS.override.md hide the AGENTS.md an account owns', () => {
  const systemHomePath = join(fakeHomeDir, '.codex')
  writeFileSync(join(systemHomePath, 'AGENTS.override.md'), 'default override\n')
  const syncs = {
    host: syncSystemCodexResourcesIntoManagedHome,
    copy: (managedHomePath: string) =>
      syncCodexGlobalInstructionsIntoManagedHome({ systemHomePath, managedHomePath })
  }
  for (const [name, sync] of Object.entries(syncs)) {
    const account = join(userDataDir, name)
    const mirrored = join(account, 'AGENTS.override.md')
    sync(account)
    expect(readFileSync(mirrored, 'utf-8')).toBe('default override\n')

    rmSync(account, { recursive: true })
    mkdirSync(account)
    writeFileSync(join(account, 'AGENTS.md'), 'account instructions\n')
    sync(account)
    expect(readFileSync(join(account, 'AGENTS.md'), 'utf-8')).toBe('account instructions\n')
    expect(existsSync(mirrored)).toBe(false)

    // Windows may refuse file links.
    if (process.platform !== 'win32') {
      symlinkSync(join(systemHomePath, 'AGENTS.override.md'), mirrored)
      sync(account)
      expect(lstatSync(mirrored).isSymbolicLink()).toBe(true)
    }
  }
})

it.skipIf(process.platform === 'win32')(
  'does not add the default override when a custom CODEX_HOME links only the default AGENTS.md',
  () => {
    const systemHomePath = join(fakeHomeDir, '.codex')
    const customHome = join(fakeHomeDir, 'custom')
    const account = join(userDataDir, 'account')
    mkdirSync(customHome)
    writeFileSync(join(systemHomePath, 'AGENTS.override.md'), 'default override\n')
    symlinkSync(join(systemHomePath, 'AGENTS.md'), join(customHome, 'AGENTS.md'))
    vi.stubEnv('CODEX_HOME', customHome)

    syncSystemCodexResourcesIntoManagedHome(account)
    expect(readFileSync(join(account, 'AGENTS.md'), 'utf-8')).toBe('default instructions\n')
    expect(existsSync(join(account, 'AGENTS.override.md'))).toBe(false)
  }
)
