import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  appendFileSync,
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
  const defaultOverride = join(fakeHomeDir, '.codex', 'AGENTS.override.md')
  const customHome = join(fakeHomeDir, 'custom-agents-only')
  const account = join(userDataDir, 'mixed-account')
  const freshAccount = join(userDataDir, 'mixed-fresh-account')
  const ownAccount = join(userDataDir, 'mixed-own-account')
  mkdirSync(customHome)
  mkdirSync(ownAccount)
  writeFileSync(defaultOverride, 'default override\n')
  writeFileSync(join(ownAccount, 'AGENTS.override.md'), 'account own override\n')

  // Initial sync mirrors default AGENTS.override.md into account.
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(join(account, 'AGENTS.override.md'), 'utf-8')).toBe('default override\n')

  // Switching to a custom CODEX_HOME with only AGENTS.md must remove the earlier default override mirror
  // and must not create one on a fresh account, while preserving an account-owned override.
  writeFileSync(join(customHome, 'AGENTS.md'), 'custom agents\n')
  vi.stubEnv('CODEX_HOME', customHome)
  syncSystemCodexResourcesIntoManagedHome(account)
  syncSystemCodexResourcesIntoManagedHome(freshAccount)
  syncSystemCodexResourcesIntoManagedHome(ownAccount)
  expect(readFileSync(join(account, 'AGENTS.md'), 'utf-8')).toBe('custom agents\n')
  expect(() => lstatSync(join(account, 'AGENTS.override.md'))).toThrow()
  expect(readFileSync(join(freshAccount, 'AGENTS.md'), 'utf-8')).toBe('custom agents\n')
  expect(() => lstatSync(join(freshAccount, 'AGENTS.override.md'))).toThrow()
  expect(readFileSync(join(ownAccount, 'AGENTS.override.md'), 'utf-8')).toBe(
    'account own override\n'
  )

  // Once the custom home has neither file, both fall back to ~/.codex again.
  rmSync(join(customHome, 'AGENTS.md'))
  syncSystemCodexResourcesIntoManagedHome(account)
  expect(readFileSync(join(account, 'AGENTS.md'), 'utf-8')).toBe('default instructions\n')
  expect(readFileSync(join(account, 'AGENTS.override.md'), 'utf-8')).toBe('default override\n')
})

it('treats a rejected custom AGENTS.override.md as absent when custom AGENTS.md applies, while honoring direct system-override links', () => {
  const defaultHome = join(fakeHomeDir, '.codex')
  const defaultOverride = join(defaultHome, 'AGENTS.override.md')
  writeFileSync(defaultOverride, 'default override\n')

  // 1. Custom CODEX_HOME has valid AGENTS.md + non-regular AGENTS.override.md (directory).
  const dirCustomHome = join(fakeHomeDir, 'custom-dir-override')
  const accountWithLink = join(userDataDir, 'rejected-dir-link-account')
  const accountWithCopy = join(userDataDir, 'rejected-dir-copy-account')
  const freshAccount = join(userDataDir, 'rejected-dir-fresh-account')
  const ownAccount = join(userDataDir, 'rejected-dir-own-account')
  mkdirSync(join(dirCustomHome, 'AGENTS.override.md'), { recursive: true })
  mkdirSync(ownAccount)
  writeFileSync(join(dirCustomHome, 'AGENTS.md'), 'custom agents from dir test\n')
  writeFileSync(join(ownAccount, 'AGENTS.override.md'), 'account own override\n')

  // Seed prior unedited default override mirrors (both normal symlink/mirror and copy-mode copy).
  syncSystemCodexResourcesIntoManagedHome(accountWithLink)
  syncCodexGlobalInstructionsIntoManagedHome({
    systemHomePath: defaultHome,
    managedHomePath: accountWithCopy
  })
  expect(readFileSync(join(accountWithLink, 'AGENTS.override.md'), 'utf-8')).toBe(
    'default override\n'
  )
  expect(readFileSync(join(accountWithCopy, 'AGENTS.override.md'), 'utf-8')).toBe(
    'default override\n'
  )

  vi.stubEnv('CODEX_HOME', dirCustomHome)
  syncSystemCodexResourcesIntoManagedHome(accountWithLink)
  syncSystemCodexResourcesIntoManagedHome(accountWithCopy)
  syncSystemCodexResourcesIntoManagedHome(freshAccount)
  syncSystemCodexResourcesIntoManagedHome(ownAccount)
  expect(readFileSync(join(accountWithLink, 'AGENTS.md'), 'utf-8')).toBe(
    'custom agents from dir test\n'
  )
  expect(() => lstatSync(join(accountWithLink, 'AGENTS.override.md'))).toThrow()
  expect(readFileSync(join(accountWithCopy, 'AGENTS.md'), 'utf-8')).toBe(
    'custom agents from dir test\n'
  )
  expect(() => lstatSync(join(accountWithCopy, 'AGENTS.override.md'))).toThrow()
  expect(readFileSync(join(freshAccount, 'AGENTS.md'), 'utf-8')).toBe(
    'custom agents from dir test\n'
  )
  expect(() => lstatSync(join(freshAccount, 'AGENTS.override.md'))).toThrow()
  expect(readFileSync(join(ownAccount, 'AGENTS.override.md'), 'utf-8')).toBe(
    'account own override\n'
  )

  if (process.platform !== 'win32') {
    // 2. Custom CODEX_HOME has valid AGENTS.md + AGENTS.override.md linked into a marked Orca account home.
    const privateHome = join(userDataDir, 'relocated-private-account')
    const accountLinkedCustom = join(fakeHomeDir, 'custom-account-linked-override')
    const staleAccount = join(userDataDir, 'rejected-link-stale-account')
    const cleanAccount = join(userDataDir, 'rejected-link-clean-account')
    mkdirSync(privateHome, { recursive: true })
    mkdirSync(accountLinkedCustom, { recursive: true })
    writeFileSync(join(privateHome, '.orca-managed-home'), 'account-a\n')
    writeFileSync(join(privateHome, 'AGENTS.override.md'), 'private account override\n')
    writeFileSync(join(accountLinkedCustom, 'AGENTS.md'), 'custom agents from link test\n')
    symlinkSync(
      join(privateHome, 'AGENTS.override.md'),
      join(accountLinkedCustom, 'AGENTS.override.md')
    )

    vi.stubEnv('CODEX_HOME', undefined)
    syncSystemCodexResourcesIntoManagedHome(staleAccount)
    expect(readFileSync(join(staleAccount, 'AGENTS.override.md'), 'utf-8')).toBe(
      'default override\n'
    )

    vi.stubEnv('CODEX_HOME', accountLinkedCustom)
    syncSystemCodexResourcesIntoManagedHome(staleAccount)
    syncSystemCodexResourcesIntoManagedHome(cleanAccount)
    expect(readFileSync(join(staleAccount, 'AGENTS.md'), 'utf-8')).toBe(
      'custom agents from link test\n'
    )
    expect(() => lstatSync(join(staleAccount, 'AGENTS.override.md'))).toThrow()
    expect(readFileSync(join(cleanAccount, 'AGENTS.md'), 'utf-8')).toBe(
      'custom agents from link test\n'
    )
    expect(() => lstatSync(join(cleanAccount, 'AGENTS.override.md'))).toThrow()

    // 3. Custom CODEX_HOME has valid AGENTS.md + AGENTS.override.md linked directly to ~/.codex/AGENTS.override.md.
    const systemLinkCustom = join(fakeHomeDir, 'custom-system-link-override')
    const systemLinkAccount = join(userDataDir, 'system-link-override-account')
    mkdirSync(systemLinkCustom, { recursive: true })
    writeFileSync(
      join(systemLinkCustom, 'AGENTS.md'),
      'custom agents with chosen system override\n'
    )
    symlinkSync(defaultOverride, join(systemLinkCustom, 'AGENTS.override.md'))

    vi.stubEnv('CODEX_HOME', systemLinkCustom)
    syncSystemCodexResourcesIntoManagedHome(systemLinkAccount)
    expect(readFileSync(join(systemLinkAccount, 'AGENTS.md'), 'utf-8')).toBe(
      'custom agents with chosen system override\n'
    )
    expect(readFileSync(join(systemLinkAccount, 'AGENTS.override.md'), 'utf-8')).toBe(
      'default override\n'
    )
  }
})
