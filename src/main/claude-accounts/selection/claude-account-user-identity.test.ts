import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { createEmptyRateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE } from '../../../shared/agent-accounts/claude/claude-sign-in-link'
import {
  captureSpawn,
  setup
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-target-account.test-fixture'
import { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import { ClaudeAccountService } from '../service'
import { claudeStateFile } from '../sign-in/claude-account-folder'
import type { ClaudeCommandConfig } from '../sign-in/claude-command-process'

vi.mock('../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null,
  execSecurityCommand: async () => {
    throw Object.assign(new Error('not found'), { code: 44 })
  }
}))

const roots: string[] = []
beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(ANTHROPIC|CLAUDE)/i.test(key)) {
      vi.stubEnv(key, undefined)
    }
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

const stateJson = (
  emailAddress: string,
  accountUuid?: string | null,
  organizationUuid?: string | null,
  organizationName?: string | null
) =>
  JSON.stringify({
    oauthAccount: {
      emailAddress,
      ...(accountUuid !== undefined ? { accountUuid } : {}),
      ...(organizationUuid !== undefined ? { organizationUuid } : {}),
      ...(organizationName !== undefined ? { organizationName } : {})
    }
  })

it('learns accountUuid on a named start, accepts email changes for the same user, and refuses other users, orgs, or unreadable files', async () => {
  const { accounts, resolve, input, dispose } = await setup()
  try {
    const file = claudeStateFile(accounts.homeB.path)
    const refused = { reason: 'claudeAccountFolderMissing' }

    // Before learning: mismatched email is refused and nothing is learned.
    await writeFile(file, stateJson('renamed@example.test', 'uuid-b', 'org-b'))
    await expect(resolve(input)).rejects.toMatchObject(refused)
    expect(accounts.savedAccount('b')?.accountUuid).toBeUndefined()

    // Old row learns accountUuid and organizationUuid on first matching named start; concurrent starts both succeed.
    await writeFile(file, stateJson('b@example.test', 'uuid-b', 'org-b'))
    expect(await Promise.allSettled([resolve(input), resolve(input)])).toEqual([
      expect.objectContaining({ status: 'fulfilled' }),
      expect.objectContaining({ status: 'fulfilled' })
    ])
    expect(accounts.savedAccount('b')).toMatchObject({
      accountUuid: 'uuid-b',
      organizationUuid: 'org-b'
    })

    // Same user with a new email is accepted on both preparation and beforeSpawn recheck.
    const renamed = stateJson('renamed@example.test', 'uuid-b', 'org-b')
    await writeFile(file, renamed)
    const spawn = await captureSpawn(resolve, input)
    await expect(spawn.beforeSpawn!(spawn.cwd, spawn.env!)).resolves.toBeUndefined()
    expect(readFileSync(file, 'utf8')).toBe(renamed)

    // Another user with the same email, missing user ID, other org, or missing org are all refused.
    for (const bad of [
      stateJson('b@example.test', 'uuid-other', 'org-b'),
      stateJson('renamed@example.test', 'uuid-other', 'org-b'),
      stateJson('b@example.test', null, 'org-b'),
      stateJson('b@example.test', 'uuid-b', 'org-other'),
      stateJson('renamed@example.test', 'uuid-b', 'org-other'),
      stateJson('b@example.test', 'uuid-b', null)
    ]) {
      await writeFile(file, bad)
      await expect(resolve(input)).rejects.toMatchObject(refused)
    }

    // Unreadable/corrupt login file is refused without altering the saved row or signing out.
    const before = { ...accounts.savedAccount('b') }
    await writeFile(file, '{not-json')
    await expect(resolve(input)).rejects.toMatchObject(refused)
    expect(accounts.savedAccount('b')).toEqual(before)
    expect(accounts.savedAccount('b')?.signedOutAt).toBeUndefined()
    expect(readFileSync(file, 'utf8')).toBe('{not-json')
  } finally {
    await dispose()
  }
})

it('saves accountUuid on sign-in, learns it silently on list, accepts email change, refuses other users/orgs, and leaves unreadable files untouched', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-account-user-id-'))
  roots.push(root)
  const home = (id: string) => join(root, 'claude-profiles', id, 'home')
  const oldRow: ClaudeManagedAccount = {
    id: 'a',
    email: 'a@example.test',
    organizationUuid: 'org-a',
    organizationName: 'Org A',
    managedAuthPath: home('a'),
    managedAuthRuntime: 'host',
    wslDistro: null,
    authMethod: 'subscription-oauth',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
  let settings: GlobalSettings = {
    ...getDefaultSettings('/tmp'),
    claudeManagedAccounts: [oldRow]
  }
  const notifications: boolean[] = []
  const runLogin = vi.fn(async (_args: string[], _cfg: ClaudeCommandConfig) => '')
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    saveAccounts: (claudeManagedAccounts) => {
      settings = { ...settings, claudeManagedAccounts }
      notifications.push(false)
    },
    dataRoot: root,
    userHome: root,
    env: {}
  })
  const service = new ClaudeAccountService(
    {
      getSettings: () => settings,
      updateSettings: (patch, options) => {
        settings = { ...settings, ...patch }
        notifications.push(Boolean(options?.notifyListeners))
      }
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
  const writeFolder = (dir: string, contents: string, creds?: object) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '.claude.json'), contents)
    if (creds) {
      writeFileSync(join(dir, '.credentials.json'), JSON.stringify(creds))
    }
  }
  const savedA = () => settings.claudeManagedAccounts.find((entry) => entry.id === 'a')!

  // Old row learns accountUuid on list without notifying listeners, bumping updatedAt, or leaking ID in summary.
  writeFolder(home('a'), stateJson('a@example.test', 'uuid-a', 'org-a', 'Org A'))
  const firstList = service.listAccounts()
  expect(savedA().accountUuid).toBe('uuid-a')
  expect(savedA().updatedAt).toBe(1)
  expect(notifications).toEqual([false])
  expect(firstList.accounts[0]).not.toHaveProperty('accountUuid')

  // Same user with a new email is accepted on list and updates the displayed email while keeping accountUuid.
  writeFolder(home('a'), stateJson('renamed@example.test', 'uuid-a', 'org-a', 'Org A'))
  const afterRename = service.listAccounts().accounts.find((entry) => entry.id === 'a')
  expect(afterRename).not.toHaveProperty('needsSignIn')
  expect(afterRename).not.toHaveProperty('accountUuid')
  expect(afterRename?.email).toBe('renamed@example.test')
  expect(savedA().accountUuid).toBe('uuid-a')

  // Another user with the same email is flagged mismatched without leaking ID and cannot be selected.
  writeFolder(home('a'), stateJson('renamed@example.test', 'uuid-other', 'org-a', 'Org A'))
  const mismatched = service.listAccounts().accounts.find((entry) => entry.id === 'a')
  expect(mismatched).toMatchObject({
    needsSignIn: true,
    mismatchedLogin: {
      email: 'renamed@example.test',
      organizationUuid: 'org-a',
      organizationName: 'Org A'
    }
  })
  expect(mismatched?.mismatchedLogin).not.toHaveProperty('accountUuid')
  expect(savedA().accountUuid).toBe('uuid-a')
  await expect(service.selectAccount('a')).rejects.toThrow(CLAUDE_ACCOUNT_NEEDS_SIGN_IN_MESSAGE)

  // Another organization for the same user is also flagged mismatched.
  writeFolder(home('a'), stateJson('renamed@example.test', 'uuid-a', 'org-other', 'Org Other'))
  expect(service.listAccounts().accounts.find((entry) => entry.id === 'a')).toMatchObject({
    needsSignIn: true,
    mismatchedLogin: { organizationUuid: 'org-other' }
  })

  // Unreadable file changes nothing on the saved row and does not sign the account out.
  const beforeUnreadable = { ...savedA() }
  writeFolder(home('a'), '{corrupt')
  expect(service.listAccounts().accounts.find((entry) => entry.id === 'a')?.needsSignIn).toBe(true)
  expect(savedA()).toEqual(beforeUnreadable)
  expect(savedA().signedOutAt).toBeUndefined()
  expect(readFileSync(join(home('a'), '.claude.json'), 'utf8')).toBe('{corrupt')

  // Adding a new account records accountUuid right away.
  runLogin.mockImplementationOnce(async (_a, cfg) => {
    writeFolder(cfg.windowsPath, stateJson('new@example.test', 'uuid-new', 'org-new', 'Org New'), {
      claudeAiOauth: { accessToken: 'tok-new' }
    })
    return ''
  })
  const added = await service.addAccount({ runtime: 'host' })
  const newRow = settings.claudeManagedAccounts.find((entry) => entry.email === 'new@example.test')
  expect(newRow?.accountUuid).toBe('uuid-new')
  expect(added.accounts.find((entry) => entry.id === newRow?.id)).not.toHaveProperty('accountUuid')

  // Re-authentication accepts the same user after an email change and refuses another user with the same email.
  runLogin.mockImplementationOnce(async (_a, cfg) => {
    writeFolder(
      cfg.windowsPath,
      stateJson('renamed@example.test', 'uuid-other', 'org-a', 'Org A'),
      { claudeAiOauth: { accessToken: 'tok-other' } }
    )
    return ''
  })
  await expect(service.reauthenticateAccount('a')).rejects.toThrow('not renamed@example.test')
  runLogin.mockImplementationOnce(async (_a, cfg) => {
    writeFolder(cfg.windowsPath, stateJson('latest@example.test', 'uuid-a', 'org-a', 'Org A'), {
      claudeAiOauth: { accessToken: 'tok-a2' }
    })
    return ''
  })
  await service.reauthenticateAccount('a')
  expect(savedA()).toMatchObject({ email: 'latest@example.test', accountUuid: 'uuid-a' })

  // A signed-out old row does not learn an ID on list, and an org-less old row cannot steal another row's org after email change.
  const signedOutRow: ClaudeManagedAccount = {
    ...oldRow,
    id: 'signed-out',
    email: 'out@example.test',
    organizationUuid: 'org-out',
    managedAuthPath: home('signed-out'),
    signedOutAt: 10
  }
  const orglessRow: ClaudeManagedAccount = {
    ...oldRow,
    id: 'orgless',
    email: 'changed-again@example.test',
    organizationUuid: null,
    managedAuthPath: home('orgless')
  }
  settings = {
    ...settings,
    claudeManagedAccounts: [...settings.claudeManagedAccounts, signedOutRow, orglessRow]
  }
  writeFolder(home('signed-out'), stateJson('out@example.test', 'uuid-out', 'org-out', 'Org Out'))
  writeFolder(home('orgless'), stateJson('changed-again@example.test', 'uuid-a', 'org-a', 'Org A'))
  const listed = service.listAccounts()
  expect(
    settings.claudeManagedAccounts.find((entry) => entry.id === 'signed-out')?.accountUuid
  ).toBeUndefined()
  expect(listed.accounts.find((entry) => entry.id === 'orgless')?.needsSignIn).toBe(true)
})
