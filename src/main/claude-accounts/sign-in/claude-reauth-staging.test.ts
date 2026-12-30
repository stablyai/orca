import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { createEmptyRateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE } from '../../../shared/agent-accounts/claude/claude-sign-in-link'
import { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import { ClaudeAccountService } from '../service'
import { CLAUDE_SIGN_IN_NOT_FINISHED_MESSAGE } from './claude-account-registration'
import type { runClaudeCommandProcess } from './claude-command-process'

vi.mock('../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null,
  execSecurityCommand: async () => {
    throw Object.assign(new Error('not found'), { code: 44 })
  }
}))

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
  const runLogin = vi.fn<typeof runClaudeCommandProcess>(async () => '')
  const removeAccountFolder = vi.fn(async (id: string) => {
    rmSync(join(root, 'claude-profiles', id), { recursive: true, force: true })
    return 'removed' as const
  })
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: root,
    env: {}
  })
  const service = new ClaudeAccountService(
    {
      getSettings: () => settings,
      updateSettingsAndFlush: async (p, options) =>
        (settings = { ...settings, ...p, ...options?.deriveUpdates?.(settings) }),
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
      removeAccountFolder,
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

  // A removal refused by its email check must not discard a pending desktop re-auth.
  const pending = await service.beginSignIn({ accountId: 'b', runtime: 'host' })
  writeLogin(pending.configDir, oauth('b'), { claudeAiOauth: { accessToken: 'tok-b2' } })
  await expect(service.removeAccount('b', 'stale@example.test')).rejects.toThrow()
  await service.finishSignIn({ accountId: 'b', runtime: 'host' })
  expect(readJson(join(home('b'), '.credentials.json')).claudeAiOauth).toEqual({
    accessToken: 'tok-b2'
  })

  // Nor may it cancel an in-flight hidden re-auth, whose failure deletes its staged login.
  const release = Promise.withResolvers<void>()
  runLogin.mockImplementationOnce(async (_a, cfg, _t, opts) => {
    writeLogin(cfg.windowsPath, oauth('b'), { claudeAiOauth: { accessToken: 'tok-b3' } })
    const aborted = new Promise((r) => opts?.signal?.addEventListener('abort', r))
    await Promise.race([release.promise, aborted])
    if (opts?.signal?.aborted) {
      throw new Error('cancelled')
    }
    return ''
  })
  const hidden = service.reauthenticateAccount('b')
  await vi.waitFor(() => expect(runLogin).toHaveBeenCalledTimes(6))
  await expect(service.removeAccount('b', 'stale@example.test')).rejects.toThrow()
  release.resolve()
  await hidden
  expect(readJson(join(home('b'), '.credentials.json')).claudeAiOauth).toEqual({
    accessToken: 'tok-b3'
  })
  // A removal whose folder deletion fails keeps the pending re-auth's staged login.
  const staged = await service.beginSignIn({ accountId: 'b', runtime: 'host' })
  writeLogin(staged.configDir, oauth('b'), { claudeAiOauth: { accessToken: 'tok-b4' } })
  removeAccountFolder.mockRejectedValueOnce(new Error('in use'))
  await expect(service.removeAccount('b', 'b@example.test')).rejects.toThrow()
  await service.finishSignIn({ accountId: 'b', runtime: 'host' })
  expect(readJson(join(home('b'), '.credentials.json')).claudeAiOauth.accessToken).toBe('tok-b4')
  // A split re-auth outliving its row's removal must neither delete nor publish under that ID.
  await service.beginSignIn({ accountId: 'b', runtime: 'host' })
  await service.removeAccount('b', 'b@example.test')
  writeLogin(home('b'), oauth('b'), { claudeAiOauth: { accessToken: 'left-behind' } })
  await service.cancelSignIn({ accountId: 'b', runtime: 'host' })
  expect(readJson(join(home('b'), '.credentials.json')).claudeAiOauth.accessToken).toBe(
    'left-behind'
  )
  await expect(service.finishSignIn({ accountId: 'b', runtime: 'host' })).rejects.toThrow()
  expect(settings.claudeManagedAccounts.map((account) => account.id)).toEqual(['a'])
})
