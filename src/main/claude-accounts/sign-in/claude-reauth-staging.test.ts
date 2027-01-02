import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '#shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '#shared/secure-storage/windows-security-addon.test-fixture'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import { CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE } from '#shared/agent-accounts/claude/claude-sign-in-link'
import type * as TrustFile from '../../claude/configuration/claude-folder-trust-file-async'
import { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import { ClaudeAccountService } from '../service'
import { claudeWindowsEntryName } from '../runtime-auth/claude-windows-credentials'
import { removeClaudeAccountFolder } from './claude-account-folder'
import { CLAUDE_SIGN_IN_NOT_FINISHED_MESSAGE } from './claude-account-registration'
import type { ClaudeCommandConfig } from './claude-command-process'
import { commitClaudeReauthStagingFolder } from './claude-reauth-staging'

vi.mock('../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null,
  execSecurityCommand: async () => {
    throw Object.assign(new Error('not found'), { code: 44 })
  }
}))

// The Windows cases run on every system, so paths keep this system's own style.
vi.mock('../../claude/configuration/claude-folder-trust-file-async', async (importOriginal) => {
  const original = await importOriginal<typeof TrustFile>()
  const style = sep === '\\' ? 'win32' : 'posix'
  return {
    ...original,
    resolveClaudeGlobalConfigFileAsync: (
      args: Parameters<typeof original.resolveClaudeGlobalConfigFileAsync>[0]
    ) => original.resolveClaudeGlobalConfigFileAsync({ ...args, style })
  }
})

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true })))

const writeLogin = (dir: string, oauthAccount: object, creds?: object, extra?: object) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '.claude.json'), JSON.stringify({ ...extra, oauthAccount }))
  if (creds) {
    writeFileSync(join(dir, '.credentials.json'), JSON.stringify(creds))
  }
}
const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8'))
const oauth = (k: 'a' | 'b') => ({
  emailAddress: `${k}@example.test`,
  organizationUuid: `org-${k}`,
  organizationName: `Org ${k.toUpperCase()}`
})

it('flags mismatches, isolates refused/failed re-auth, and merges mcpOAuth only on same-account re-auth', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-reauth-'))
  roots.push(root)
  const home = (id: string) => join(root, 'claude-profiles', id, 'home')
  const row = (k: 'a' | 'b') => ({
    id: k,
    email: `${k}@example.test`,
    organizationUuid: `org-${k}`,
    organizationName: `Org ${k.toUpperCase()}`,
    managedAuthPath: home(k),
    managedAuthRuntime: 'host' as const,
    wslDistro: null,
    authMethod: 'subscription-oauth' as const,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  })
  let settings: GlobalSettings = {
    ...getDefaultSettings('/tmp'),
    claudeManagedAccounts: [row('a'), row('b')]
  }
  const runLogin = vi.fn(async (_args: string[], _cfg: ClaudeCommandConfig) => '')
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: root,
    env: {}
  })
  const service = new ClaudeAccountService(
    {
      getSettings: () => settings,
      updateSettingsAndFlush: vi.fn(),
      updateSettings: (p) => (settings = { ...settings, ...p })
    },
    {
      evictInactiveClaudeCache: vi.fn(),
      refreshForClaudeAccountChange: vi.fn(async () => createEmptyRateLimitState())
    },
    {
      router,
      syncForCurrentSelection: vi.fn(async () => {}),
      publishAll: vi.fn(async () => {}),
      prepareAccountFolder: vi.fn(async (id: string) => {
        mkdirSync(home(id), { recursive: true })
        return { configDir: home(id), readPath: home(id) }
      }),
      removeAccountFolder: vi.fn(async (id: string) =>
        rmSync(join(root, 'claude-profiles', id), { recursive: true, force: true })
      ),
      getRuntimeConfigDir: () => join(root, '.claude')
    },
    runLogin
  )
  const nextLogin = (account: object, creds?: object) =>
    runLogin.mockImplementationOnce(async (_a, cfg) => {
      expect(cfg.windowsPath).not.toBe(home('a'))
      writeLogin(cfg.windowsPath, account, creds)
      return ''
    })

  const origCreds = { claudeAiOauth: { accessToken: 'tok-a' }, mcpOAuth: { s1: { token: 'keep' } } }
  writeLogin(home('a'), oauth('a'), origCreds, {
    projects: { '/repo': { hasTrustDialogAccepted: true } }
  })
  writeLogin(home('b'), oauth('b'), { claudeAiOauth: { accessToken: 'tok-b' } })

  for (const [account, creds, err] of [
    [oauth('b'), { claudeAiOauth: { accessToken: 'tok-b' } }, 'already uses'],
    [
      { emailAddress: 'c@example.test', organizationUuid: 'org-c' },
      { claudeAiOauth: { accessToken: 'tok-c' } },
      'not a@example.test (Org A)'
    ],
    [oauth('a'), undefined, 'could not find the new credentials']
  ] as const) {
    nextLogin(account, creds)
    await expect(service.reauthenticateAccount('a')).rejects.toThrow(err)
  }
  await expect(service.finishSignIn({ accountId: 'a', runtime: 'host' })).rejects.toThrow(
    CLAUDE_SIGN_IN_NOT_FINISHED_MESSAGE
  )
  expect(readJson(join(home('a'), '.credentials.json'))).toEqual(origCreds)
  expect(
    readdirSync(join(root, 'claude-profiles', 'a')).filter((name) => name.startsWith('.reauth-'))
  ).toEqual([])

  nextLogin(
    { ...oauth('a'), organizationName: 'Org A2' },
    { claudeAiOauth: { accessToken: 'tok-a2' } }
  )
  await service.reauthenticateAccount('a')
  expect(readJson(join(home('a'), '.credentials.json'))).toEqual({
    claudeAiOauth: { accessToken: 'tok-a2' },
    mcpOAuth: { s1: { token: 'keep' } }
  })
  expect(readJson(join(home('a'), '.claude.json')).projects).toEqual({
    '/repo': { hasTrustDialogAccepted: true }
  })

  writeLogin(home('a'), oauth('b'), {
    claudeAiOauth: { accessToken: 'tok-b' },
    mcpOAuth: { leak: { token: 'b' } }
  })
  expect(service.listAccounts().accounts.find((e) => e.id === 'a')).toMatchObject({
    email: 'a@example.test',
    needsSignIn: true,
    mismatchedLogin: {
      email: 'b@example.test',
      organizationUuid: 'org-b',
      organizationName: 'Org B'
    }
  })
  expect(settings.claudeManagedAccounts.find((e) => e.id === 'a')?.email).toBe('a@example.test')
  await expect(service.selectAccount('a')).rejects.toThrow(CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE)
  expect(router.accountUsagePreparation('a')).toMatchObject({
    provenance: 'profile:unavailable',
    usageError: CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE
  })

  nextLogin(oauth('a'), { claudeAiOauth: { accessToken: 'tok-healed' } })
  await service.reauthenticateAccount('a')
  expect(readJson(join(home('a'), '.credentials.json'))).toEqual({
    claudeAiOauth: { accessToken: 'tok-healed' }
  })
})

/** Two saved accounts and the computer's own login in entries, with `a` signed in again in staging. */
function windowsAccounts({ switchOn = true, stagedInEntry = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'claude-reauth-win-'))
  const folder = (dir: string) => ({ configDir: dir, readPath: dir })
  const a = folder(join(root, 'claude-profiles', 'a', 'home'))
  const b = folder(join(root, 'claude-profiles', 'b', 'home'))
  const staging = folder(join(root, 'claude-profiles', 'a', '.reauth-1'))
  const cachedGrowthBookFeatures = { tengu_windows_credman: switchOn }
  const fresh = { claudeAiOauth: { accessToken: 'new' } }
  writeLogin(a.readPath, oauth('a'), undefined, { cachedGrowthBookFeatures })
  writeLogin(staging.readPath, oauth('a'), stagedInEntry ? undefined : fresh)
  const old = JSON.stringify({ claudeAiOauth: { accessToken: 'old' }, mcpOAuth: { s: 'kept' } })
  const text = Buffer.from(old).toString('base64')
  const name = claudeWindowsEntryName(a.configDir)
  const others = {
    [claudeWindowsEntryName(b.configDir)]: 'b',
    [claudeWindowsEntryName(undefined)]: 'own'
  }
  const store = new Map<string, string>([
    [`${name}#m`, JSON.stringify({ n: 1, l: text.length })],
    [`${name}#0`, text],
    ...Object.entries(others),
    ...(stagedInEntry
      ? [[claudeWindowsEntryName(staging.configDir), JSON.stringify(fresh)] as const]
      : [])
  ])
  const refused = { deletes: false, reads: false }
  const claude = { saves: () => {} }
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  setWindowsSecurityForTests({
    ...createFakeWindowsSecurity(),
    readGenericCredentialAsync: async (target) => {
      if (refused.reads) {
        throw Object.assign(new Error('CredReadW failed'), { win32Code: 1450 })
      }
      return store.has(target) ? Buffer.from(store.get(target)!) : null
    },
    deleteGenericCredentialAsync: async (target) => {
      if (refused.deletes) {
        throw Object.assign(new Error('CredDeleteW failed'), { win32Code: 5 })
      }
      const deleted = store.delete(target)
      if (deleted && target === `${name}#m`) {
        claude.saves()
      }
      return deleted
    }
  })
  onTestFinished(() => {
    vi.restoreAllMocks()
    resetWindowsSecurityLoadForTests()
    rmSync(root, { recursive: true, force: true })
  })
  const file = join(a.readPath, '.credentials.json')
  const commit = () => commitClaudeReauthStagingFolder(staging, a, { runtime: 'host' }, true)
  return { root, a, store, others, refused, claude, file, commit, old, name }
}

it.each([{}, { stagedInEntry: true }, { switchOn: false }])(
  'replaces only this account’s Windows entry with the new login (%o)',
  async (setup) => {
    const { store, others, file, commit } = windowsAccounts(setup)
    await commit()
    expect(readJson(file)).toEqual({
      claudeAiOauth: { accessToken: 'new' },
      mcpOAuth: { s: 'kept' }
    })
    expect(Object.fromEntries(store)).toMatchObject(others)
    expect([...store.keys()].filter((key) => key.includes('#'))).toEqual([])
  }
)

it('keeps the old login when its Windows entry can’t be deleted or the account can’t be saved', async () => {
  const { a, store, refused, file, commit, old, name } = windowsAccounts()
  refused.deletes = true
  await expect(commit()).rejects.toThrow('could not find the new credentials')
  expect(existsSync(file)).toBe(false)
  expect(store.has(`${name}#m`)).toBe(true)

  refused.deletes = false
  rmSync(join(a.readPath, '.claude.json'))
  mkdirSync(join(a.readPath, '.claude.json'))
  await expect(commit()).rejects.toThrow('Could not update the Claude account state')
  expect(readFileSync(file, 'utf8')).toBe(old)
  expect(store.has(`${name}#m`)).toBe(false)
})

it('removes an account’s own Windows entries and no other login', async () => {
  const { root, store, others } = windowsAccounts({ stagedInEntry: true })
  await removeClaudeAccountFolder(root, 'a', false)
  expect(Object.fromEntries(store)).toEqual(others)
})

it.each(['reads', 'deletes'] as const)(
  'signs in again as before when Windows fails %s of an entry Claude does not use',
  async (failing) => {
    const { refused, file, commit } = windowsAccounts({ switchOn: false })
    refused[failing] = true
    await commit()
    expect(readJson(file).claudeAiOauth).toEqual({ accessToken: 'new' })
  }
)

it('leaves the pieces a running Claude saves while the old login goes away', async () => {
  const { store, claude, commit, name } = windowsAccounts()
  claude.saves = () => store.set(`${name}#p`, '1').set(`${name}#0`, 'newer')
  await commit()
  expect(store.get(`${name}#0`)).toBe('newer')
})

it('finishes removing an account whose Windows entry can’t be deleted', async () => {
  const { root, refused } = windowsAccounts()
  refused.deletes = true
  await removeClaudeAccountFolder(root, 'a', false)
  expect(existsSync(join(root, 'claude-profiles', 'a'))).toBe(false)
})
