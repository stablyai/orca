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
import type { ClaudeCommandConfig } from './claude-command-process'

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
