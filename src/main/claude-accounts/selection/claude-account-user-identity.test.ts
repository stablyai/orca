import {
  appendFileSync,
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ClaudeManagedAccount } from '#shared/agent-accounts/managed-account-types'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { accountMoveSchedule } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-cache'
import { switchFreeIdentity } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { applyAutomaticAccountSwitchSettingsUpdate } from '../../persistence/applying-settings/automatic-account-switch-settings-update'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { settingsChangedPayload, windowSettings } from '../../ipc/settings/shared-settings-handlers'
import {
  captureSpawn,
  setup
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-target-account.test-fixture'
import { checkClaudeTarget } from '../../claude/structured/launch/claude-launch-account'
import { getClaudeProfileRouter } from '../profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import { ClaudeAccountService } from '../service'
import type * as MergedDirectoryLink from '../../filesystem/merged-directory-link'
import type * as ClaudeAccountFolder from '../sign-in/claude-account-folder'
import { claudeStateFile, isSameClaudeLogin } from '../sign-in/claude-account-folder'
import type { ClaudeCommandConfig } from '../sign-in/claude-command-process'

vi.mock('../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null,
  execSecurityCommand: async () => {
    throw Object.assign(new Error('not found'), { code: 44 })
  }
}))

const hooks = vi.hoisted(
  (): {
    duringSignInRead: (() => void) | undefined
    afterUnlink: ((path: string) => void) | undefined
    track: ReturnType<typeof vi.fn>
  } => ({
    duringSignInRead: undefined,
    afterUnlink: undefined,
    track: vi.fn()
  })
)
vi.mock('../../telemetry/client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  track: hooks.track
}))
vi.mock('../../filesystem/merged-directory-link', async (importOriginal) => {
  const original = await importOriginal<typeof MergedDirectoryLink>()
  return {
    ...original,
    removeDirectoryLink: async (path: string) => {
      await original.removeDirectoryLink(path)
      hooks.afterUnlink?.(path)
    }
  }
})
vi.mock('../sign-in/claude-account-folder', async (importOriginal) => {
  const original = await importOriginal<typeof ClaudeAccountFolder>()
  return {
    ...original,
    readClaudeFolderLoginAsync: async (stateFile: string) => {
      const login = await original.readClaudeFolderLoginAsync(stateFile)
      if (stateFile.includes('.reauth-')) {
        hooks.duringSignInRead?.()
      }
      return login
    }
  }
})

const cleanups: (() => unknown)[] = []
beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (/^(ANTHROPIC|CLAUDE)/i.test(key)) {
      vi.stubEnv(key, undefined)
    }
  }
})
afterEach(async () => {
  hooks.afterUnlink = undefined
  hooks.track.mockReset()
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
  vi.unstubAllEnvs()
})

const writeLogin = (home: string, emailAddress: string, accountUuid?: string, org?: string) => {
  const file = claudeStateFile(home)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(
    file,
    JSON.stringify({ oauthAccount: { emailAddress, accountUuid, organizationUuid: org } })
  )
  writeFileSync(
    join(home, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: `token-${accountUuid}` } })
  )
}

const writeExpiredLogin = (home: string, emailAddress: string) => {
  writeLogin(home, emailAddress)
  writeFileSync(
    join(home, '.credentials.json'),
    JSON.stringify({
      claudeAiOauth: {
        accessToken: 'expired-access',
        refreshToken: 'expired-refresh',
        expiresAt: 1,
        refreshTokenExpiresAt: 1
      }
    })
  )
}

async function namedStart() {
  const rig = await setup()
  cleanups.push(rig.dispose)
  return { ...rig, home: rig.accounts.homeB.path, user: () => rig.accounts.savedAccount('b') }
}
const refused = { reason: 'claudeAccountFolderMissing' }

it('learns the user on a named start and then follows that user, not the email', async () => {
  const { resolve, input, home, user } = await namedStart()
  writeLogin(home, 'renamed@example.test', 'user-b', 'org-b')
  await expect(resolve(input)).rejects.toMatchObject(refused)
  expect(user()?.claudeUser).toBeUndefined()

  writeLogin(home, 'b@example.test', 'user-b', 'org-b')
  await Promise.all([resolve(input), resolve(input)])
  expect(user()?.claudeUser).toEqual({ id: 'user-b', organizationUuid: 'org-b' })

  writeLogin(home, 'renamed@example.test', 'user-b', 'org-b')
  const spawn = await captureSpawn(resolve, input)
  await expect(spawn.beforeSpawn!(spawn.cwd, spawn.env!)).resolves.toBeUndefined()

  for (const [id, org] of [
    ['user-other', 'org-b'],
    ['user-b', 'org-other']
  ]) {
    writeLogin(home, 'b@example.test', id, org)
    await expect(resolve(input)).rejects.toMatchObject(refused)
  }
})

it('keeps the email comparison while either side lacks an ID', async () => {
  const { resolve, input, home, user } = await namedStart()
  writeLogin(home, 'b@example.test', 'user-b')
  await resolve(input)
  expect(user()?.claudeUser).toBeUndefined()

  writeLogin(home, 'b@example.test', 'user-b', 'org-b')
  await resolve(input)
  writeLogin(home, 'b@example.test', 'user-b')
  await resolve(input)
  writeLogin(home, 'b@example.test', undefined, 'org-b')
  await resolve(input)
  writeLogin(home, 'renamed@example.test', 'user-b')
  await expect(resolve(input)).rejects.toMatchObject(refused)

  const live = { email: 'b@example.test', organizationUuid: 'org-b', organizationName: null }
  const claudeUser = { id: 'user-b', organizationUuid: 'org-b' }
  expect(isSameClaudeLogin({ ...live, claudeUser }, { ...live, organizationUuid: null })).toBe(true)
})

it('learns nothing when the start, account or selection changed after the login was read', async () => {
  const { accounts, resolve, input, home, user } = await namedStart()
  writeLogin(home, 'b@example.test', 'user-b', 'org-b')
  const spawn = await captureSpawn(resolve, {
    ...input,
    targetAccount: { accountId: 'b', current: () => true }
  })
  expect(user()?.claudeUser?.id).toBe('user-b')
  // Runs `change` at the last fence of a recheck, after its login read.
  const recheck = (change: () => boolean) => {
    accounts.forgetUser('b')
    let fences = 0
    const target = { accountId: 'b', current: () => ++fences < 2 || change() }
    return checkClaudeTarget(target, getClaudeProfileRouter(), spawn.accountRecipe!)
  }
  await expect(recheck(() => false)).rejects.toBeDefined()
  expect(user()?.claudeUser).toBeUndefined()
  await recheck(() => {
    accounts.select('b')
    return true
  })
  expect(user()?.claudeUser).toBeUndefined()
  await recheck(() => {
    accounts.forgetUser('b')
    return true
  })
  expect(user()?.claudeUser).toBeUndefined()
  await recheck(() => true)
  expect(user()?.claudeUser?.id).toBe('user-b')
})

function savedAccounts(rows: Partial<ClaudeManagedAccount>[], configDir?: string) {
  const root = mkdtempSync(join(tmpdir(), 'claude-account-user-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const home = (id: string) => join(root, 'claude-profiles', id, 'home')
  const base = { authMethod: 'subscription-oauth', managedAuthRuntime: 'host' } as const
  let settings: GlobalSettings = {
    ...getDefaultSettings('/tmp'),
    claudeManagedAccounts: rows.map((row, index) => ({
      ...base,
      id: String(index),
      email: 'a@example.test',
      managedAuthPath: home(String(index)),
      organizationUuid: 'org-a',
      organizationName: null,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1,
      ...row
    }))
  }
  const updateSettings = vi.fn((patch: Partial<GlobalSettings>) => {
    applyAutomaticAccountSwitchSettingsUpdate(settings, patch, patch)
    settings = { ...settings, ...patch }
  })
  const getSettings = () => settings
  const login = vi.fn(async (_args: string[], _folder: ClaudeCommandConfig) => '')
  const router = new ClaudeProfileRouter({
    getSettings,
    dataRoot: root,
    userHome: root,
    env: { CLAUDE_CONFIG_DIR: configDir }
  })
  const service = new ClaudeAccountService(
    {
      getSettings,
      updateSettings,
      updateSettingsAndFlush: async (patch, options) => {
        updateSettings({ ...patch, ...options?.deriveUpdates?.(settings) })
        return settings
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
      removeAccountFolder: (id) => router.removeAccount(id),
      getRuntimeConfigDir: () => join(root, '.claude')
    },
    login
  )
  return {
    service,
    router,
    home,
    updateSettings,
    settings: getSettings,
    signInAs: (email: string, id: string) =>
      login.mockImplementationOnce(async (_args, folder) => {
        writeLogin(folder.windowsPath, email, id, 'org-a')
        return ''
      })
  }
}
const known = { claudeUser: { id: 'user-secret', organizationUuid: 'org-a' } }

it('keeps the end of an answer in shared history when its account is removed mid-turn', async () => {
  const { service, home, router } = savedAccounts([{}, { email: 'b@example.test' }])
  writeLogin(home('0'), 'a@example.test')
  writeLogin(home('1'), 'b@example.test')
  const shared = join(router.systemDefaultHome(), 'projects')
  mkdirSync(shared, { recursive: true })
  for (const id of ['0', '1']) {
    symlinkSync(shared, join(home(id), 'projects'), 'junction')
  }
  const transcript = join(home('0'), 'projects', 'chat.jsonl')
  writeFileSync(transcript, 'start\n')
  await service.removeAccount('0')
  expect(existsSync(join(home('0'), '.credentials.json'))).toBe(false)
  expect(existsSync(join(home('1'), '.credentials.json'))).toBe(true)
  expect(hooks.track).toHaveBeenCalledWith('claude_account_removed', {
    result: 'no_private_history'
  })
  mkdirSync(dirname(transcript), { recursive: true })
  appendFileSync(transcript, 'end\n')
  expect(readFileSync(join(home('1'), 'projects', 'chat.jsonl'), 'utf8')).toBe('start\nend\n')
})

it('keeps private history, links and history merge leftovers while deleting logins and other leftovers', async () => {
  const { service, home, router, settings } = savedAccounts([{}])
  writeLogin(home('0'), 'a@example.test')
  const sharedTranscripts = join(router.systemDefaultHome(), 'transcripts')
  mkdirSync(sharedTranscripts, { recursive: true })
  writeFileSync(join(sharedTranscripts, 'shared.jsonl'), 'shared\n')
  mkdirSync(join(home('0'), 'projects'), { recursive: true })
  writeFileSync(join(home('0'), 'projects', 'private.jsonl'), 'private-chat\n')
  writeFileSync(join(home('0'), 'history.jsonl'), 'prompt\n')
  writeFileSync(join(home('0'), 'history.jsonl.orca-profile-merge'), 'pending-prompt\n')
  writeFileSync(join(home('0'), 'history.jsonl.orca-profile-conflict'), 'conflict-prompt\n')
  symlinkSync(sharedTranscripts, join(home('0'), 'transcripts'), 'junction')
  symlinkSync(join(router.systemDefaultHome(), 'missing-todos'), join(home('0'), 'todos'), 'dir')
  mkdirSync(join(home('0'), 'transcripts.orca-profile-merge'), { recursive: true })
  writeFileSync(join(home('0'), 'transcripts.orca-profile-merge', 'leftover.jsonl'), 'leftover\n')
  mkdirSync(join(home('0'), 'transcripts.1700000000000.orca-profile-merge'), { recursive: true })
  writeFileSync(
    join(home('0'), 'transcripts.1700000000000.orca-profile-merge', 'dated.jsonl'),
    'dated\n'
  )
  mkdirSync(join(home('0'), 'sessions'), { recursive: true })
  writeFileSync(join(home('0'), 'sessions', 'live.json'), '{}')
  mkdirSync(join(home('0'), 'plugins.orca-profile-merge'), { recursive: true })
  writeFileSync(join(home('0'), 'plugins.orca-profile-merge', 'key.json'), 'secret')
  writeFileSync(join(home('0'), 'settings.json'), '{}')

  await service.removeAccount('0')

  expect(settings().claudeManagedAccounts).toEqual([])
  expect(existsSync(join(home('0'), '.credentials.json'))).toBe(false)
  expect(existsSync(join(home('0'), '.claude.json'))).toBe(false)
  expect(existsSync(join(home('0'), 'settings.json'))).toBe(false)
  expect(existsSync(join(home('0'), 'sessions'))).toBe(false)
  expect(existsSync(join(home('0'), 'plugins.orca-profile-merge'))).toBe(false)
  expect(readFileSync(join(home('0'), 'projects', 'private.jsonl'), 'utf8')).toBe('private-chat\n')
  expect(readFileSync(join(home('0'), 'history.jsonl'), 'utf8')).toBe('prompt\n')
  expect(readFileSync(join(home('0'), 'history.jsonl.orca-profile-merge'), 'utf8')).toBe(
    'pending-prompt\n'
  )
  expect(readFileSync(join(home('0'), 'history.jsonl.orca-profile-conflict'), 'utf8')).toBe(
    'conflict-prompt\n'
  )
  expect(
    readFileSync(join(home('0'), 'transcripts.orca-profile-merge', 'leftover.jsonl'), 'utf8')
  ).toBe('leftover\n')
  expect(
    readFileSync(
      join(home('0'), 'transcripts.1700000000000.orca-profile-merge', 'dated.jsonl'),
      'utf8'
    )
  ).toBe('dated\n')
  expect(lstatSync(join(home('0'), 'transcripts')).isSymbolicLink()).toBe(true)
  expect(lstatSync(join(home('0'), 'todos')).isSymbolicLink()).toBe(true)
  expect(readFileSync(join(sharedTranscripts, 'shared.jsonl'), 'utf8')).toBe('shared\n')
  expect(hooks.track).toHaveBeenCalledTimes(1)
  expect(hooks.track).toHaveBeenCalledWith('claude_account_removed', {
    result: 'private_history_kept'
  })
})

it('removes an unsaved link-only folder completely but keeps real history on a cancelled add', async () => {
  const { service, home, router } = savedAccounts([])
  const sharedProjects = join(router.systemDefaultHome(), 'projects')
  mkdirSync(sharedProjects, { recursive: true })
  writeFileSync(join(sharedProjects, 'keep.jsonl'), 'shared\n')

  const linksOnly = home('cancelled-links')
  mkdirSync(linksOnly, { recursive: true })
  writeFileSync(join(dirname(linksOnly), 'profile.json'), '{}')
  symlinkSync(sharedProjects, join(linksOnly, 'projects'), 'junction')
  writeFileSync(join(linksOnly, '.credentials.json'), 'login')
  await service.cancelSignIn({ accountId: 'cancelled-links', runtime: 'host' })
  expect(existsSync(dirname(linksOnly))).toBe(false)
  expect(readFileSync(join(sharedProjects, 'keep.jsonl'), 'utf8')).toBe('shared\n')

  const withPrivate = home('cancelled-private')
  mkdirSync(join(withPrivate, 'projects'), { recursive: true })
  writeFileSync(join(withPrivate, 'projects', 'unsaved.jsonl'), 'unsaved-chat\n')
  symlinkSync(sharedProjects, join(withPrivate, 'transcripts'), 'junction')
  await service.cancelSignIn({ accountId: 'cancelled-private', runtime: 'host' })
  expect(existsSync(join(withPrivate, 'transcripts'))).toBe(false)
  expect(readFileSync(join(withPrivate, 'projects', 'unsaved.jsonl'), 'utf8')).toBe(
    'unsaved-chat\n'
  )
  expect(readFileSync(join(sharedProjects, 'keep.jsonl'), 'utf8')).toBe('shared\n')
  expect(hooks.track).not.toHaveBeenCalled()
})

it('keeps a folder created late during cleanup and keeps the row when a login comes back', async () => {
  const { service, home, settings } = savedAccounts([{}, { email: 'b@example.test' }])
  const trigger = join(home('0'), 'cache-link')
  writeLogin(home('0'), 'a@example.test')
  symlinkSync(join(dirname(home('0')), 'nowhere'), trigger)
  hooks.afterUnlink = (path) => {
    if (path === trigger) {
      mkdirSync(join(home('0'), 'projects'), { recursive: true })
      writeFileSync(join(home('0'), 'projects', 'late.jsonl'), 'late-chat\n')
    }
  }
  await service.removeAccount('0')
  expect(readFileSync(join(home('0'), 'projects', 'late.jsonl'), 'utf8')).toBe('late-chat\n')
  expect(hooks.track).toHaveBeenCalledWith('claude_account_removed', {
    result: 'private_history_kept'
  })

  hooks.track.mockClear()
  const trigger2 = join(home('1'), 'cache-link')
  writeLogin(home('1'), 'b@example.test')
  symlinkSync(join(dirname(home('1')), 'nowhere'), trigger2)
  hooks.afterUnlink = (path) => {
    if (path === trigger2) {
      writeFileSync(join(home('1'), '.credentials.json'), 'returned-login')
    }
  }
  await expect(service.removeAccount('1')).rejects.toThrow('delete')
  expect(settings().claudeManagedAccounts.map(({ id }) => id)).toEqual(['1'])
  expect(hooks.track).toHaveBeenCalledWith('claude_account_removed', {
    result: 'cleanup_failed'
  })
})

it('deletes late temporary credential files in home and reauth folders and keeps the row if deletion fails', async () => {
  const { service, home, settings } = savedAccounts([{}, { email: 'b@example.test' }])
  const trigger = join(home('0'), 'cache-link')
  writeLogin(home('0'), 'a@example.test')
  symlinkSync(join(dirname(home('0')), 'nowhere'), trigger)
  const reauthDir = join(dirname(home('0')), '.reauth-late')
  hooks.afterUnlink = (path) => {
    if (path === trigger) {
      writeFileSync(join(home('0'), '.credentials.json.tmp.12345678'), 'late-token')
      mkdirSync(reauthDir, { recursive: true })
      writeFileSync(join(reauthDir, '.credentials.json.tmp.87654321'), 'late-reauth-token')
    }
  }
  await service.removeAccount('0')
  expect(existsSync(join(home('0'), '.credentials.json.tmp.12345678'))).toBe(false)
  expect(existsSync(join(reauthDir, '.credentials.json.tmp.87654321'))).toBe(false)
  expect(existsSync(dirname(home('0')))).toBe(false)
  expect(hooks.track).toHaveBeenCalledWith('claude_account_removed', {
    result: 'no_private_history'
  })

  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    hooks.track.mockClear()
    const trigger2 = join(home('1'), 'cache-link')
    writeLogin(home('1'), 'b@example.test')
    symlinkSync(join(dirname(home('1')), 'nowhere'), trigger2)
    const lockedReauth = join(dirname(home('1')), '.reauth-locked')
    hooks.afterUnlink = (path) => {
      if (path === trigger2) {
        mkdirSync(lockedReauth, { recursive: true })
        writeFileSync(join(lockedReauth, '.credentials.json.tmp.99999999'), 'locked-token')
        chmodSync(lockedReauth, 0o500)
      }
    }
    try {
      await expect(service.removeAccount('1')).rejects.toThrow('delete')
      expect(settings().claudeManagedAccounts.map(({ id }) => id)).toEqual(['1'])
      expect(hooks.track).toHaveBeenCalledWith('claude_account_removed', {
        result: 'cleanup_failed'
      })
    } finally {
      if (existsSync(lockedReauth)) {
        chmodSync(lockedReauth, 0o700)
      }
    }
    hooks.afterUnlink = undefined
    await service.removeAccount('1')
    expect(existsSync(join(lockedReauth, '.credentials.json.tmp.99999999'))).toBe(false)
    expect(settings().claudeManagedAccounts).toEqual([])
  }
})

it('removes a cancelled-add history.jsonl hard link only when it is still the shared file', async () => {
  const { service, home, router } = savedAccounts([])
  const sharedDir = router.systemDefaultHome()
  mkdirSync(sharedDir, { recursive: true })
  const sharedHistory = join(sharedDir, 'history.jsonl')
  writeFileSync(sharedHistory, 'shared-prompt\n')

  const sharedLinked = home('cancelled-hardlink-shared')
  mkdirSync(sharedLinked, { recursive: true })
  linkSync(sharedHistory, join(sharedLinked, 'history.jsonl'))
  writeFileSync(join(sharedLinked, 'history.jsonl.orca-profile-link'), 'link-record\n')
  await service.cancelSignIn({ accountId: 'cancelled-hardlink-shared', runtime: 'host' })
  expect(existsSync(dirname(sharedLinked))).toBe(false)
  expect(readFileSync(sharedHistory, 'utf8')).toBe('shared-prompt\n')

  const localHardlink = home('cancelled-hardlink-private')
  mkdirSync(localHardlink, { recursive: true })
  const unrelatedBackup = join(sharedDir, 'other-history.jsonl')
  writeFileSync(unrelatedBackup, 'private-prompt\n')
  linkSync(unrelatedBackup, join(localHardlink, 'history.jsonl'))
  await service.cancelSignIn({ accountId: 'cancelled-hardlink-private', runtime: 'host' })
  expect(readFileSync(join(localHardlink, 'history.jsonl'), 'utf8')).toBe('private-prompt\n')
})

it('fails removal and keeps the row when a temporary credential file is renamed to .credentials.json during final cleanup', async () => {
  const { service, home, settings } = savedAccounts([{}])
  writeLogin(home('0'), 'a@example.test')
  mkdirSync(join(home('0'), 'projects'), { recursive: true })
  writeFileSync(join(home('0'), 'projects', 'first.jsonl'), 'keep\n')
  const trigger = join(home('0'), 'cache-link')
  const lateTempLink = join(home('0'), '.credentials.json.tmp.abcdef12')
  symlinkSync(join(dirname(home('0')), 'nowhere'), trigger)
  hooks.afterUnlink = (path) => {
    if (path === trigger) {
      symlinkSync(join(dirname(home('0')), 'nowhere'), lateTempLink)
    } else if (path === lateTempLink) {
      const staged = join(home('0'), '.credentials.json.tmp.staged')
      writeFileSync(staged, 'renamed-login')
      renameSync(staged, join(home('0'), '.credentials.json'))
    }
  }
  await expect(service.removeAccount('0')).rejects.toThrow('delete')
  expect(settings().claudeManagedAccounts.map(({ id }) => id)).toEqual(['0'])
  expect(readFileSync(join(home('0'), 'projects', 'first.jsonl'), 'utf8')).toBe('keep\n')
  expect(hooks.track).toHaveBeenCalledWith('claude_account_removed', {
    result: 'cleanup_failed'
  })
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'removes the login despite a locked file and keeps the account for retry',
  async () => {
    const { service, home, settings } = savedAccounts([{}])
    writeLogin(home('0'), 'a@example.test')
    const locked = join(home('0'), 'debug')
    mkdirSync(locked)
    writeFileSync(join(locked, 'busy'), 'busy')
    const privateFile = join(home('0'), 'settings.json')
    writeFileSync(privateFile, 'private')
    chmodSync(locked, 0o500)
    try {
      await expect(service.removeAccount('0')).rejects.toThrow('delete')
      expect(existsSync(join(home('0'), '.credentials.json'))).toBe(false)
      expect(existsSync(privateFile)).toBe(false)
      expect(settings().claudeManagedAccounts[0]?.id).toBe('0')
    } finally {
      chmodSync(locked, 0o700)
    }
    await service.removeAccount('0')
    expect(settings().claudeManagedAccounts).toEqual([])
  }
)

it('keeps the observed System default when a legacy login appears mid-listing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-default-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const { service, router } = savedAccounts([], dir)
  const read = router.systemDefaultLoginAsync.bind(router)
  vi.spyOn(router, 'systemDefaultLoginAsync').mockImplementationOnce(async () => {
    const login = await read()
    writeFileSync(
      join(dir, '.config.json'),
      JSON.stringify({
        oauthAccount: { emailAddress: 'new@example.test', organizationUuid: 'new-org' }
      })
    )
    return login
  })
  expect((await service.listAccountsAsync()).systemDefaultEmail).toBeUndefined()
  expect(await service.listAccountsAsync()).toMatchObject({
    systemDefaultEmail: 'new@example.test',
    systemDefaultOrganizationUuid: 'new-org'
  })
})

it('refuses to select a managed account whose access and refresh logins both expired', async () => {
  const { service, home, settings } = savedAccounts([{}])
  writeExpiredLogin(home('0'), 'a@example.test')

  await expect(service.selectAccount('0')).rejects.toThrow(/sign in/i)
  expect(settings().activeClaudeManagedAccountId).toBeNull()
})

it('writes nothing on listing and never hands the user ID to a list or a window', () => {
  const { service, home, updateSettings, settings } = savedAccounts([{}, known])
  writeLogin(home('0'), 'a@example.test', 'user-secret', 'org-a')
  writeLogin(home('1'), 'a@example.test', 'user-other-secret', 'org-a')
  const listed = service.listAccounts()
  expect(listed.accounts.map((account) => Boolean(account.mismatchedLogin))).toEqual([false, true])
  expect(updateSettings).not.toHaveBeenCalled()

  const { claudeManagedAccounts } = settings()
  expect(claudeManagedAccounts[1]?.claudeUser?.id).toBe('user-secret')
  const sent = [
    listed,
    windowSettings(settings()),
    settingsChangedPayload({ claudeManagedAccounts }, settings())
  ]
  expect(JSON.stringify(sent)).toContain('a@example.test')
  expect(JSON.stringify(sent)).not.toContain('secret')
})

it('lists a renamed user under the new email unless another account already has it', () => {
  const alone = savedAccounts([known])
  alone.updateSettings({ accountCooldowns: { claude: { 'v1:m:0:all': 50000 } } })
  const hold = switchTargetHold('claude', alone.settings, () => null)
  const cut = { turnItemId: 'turn', resetsAt: 60000 }
  const move = {
    cut: switchFreeIdentity(cut),
    to: { variable: 'CLAUDE_CONFIG_DIR' as const, path: alone.home('0') },
    at: 9000,
    targetHold: (now: number) => hold('0', undefined, now)
  }
  const deadline = () => accountMoveSchedule(move, cut, 10000).cut.resetsAt
  expect(deadline()).toBe(50000)
  writeLogin(alone.home('0'), 'new@example.test', 'user-secret', 'org-a')
  expect(alone.service.listAccounts().accounts[0]).toMatchObject({ email: 'new@example.test' })
  expect(deadline()).toBe(50000)
  expect(alone.settings().claudeManagedAccounts[0]).toMatchObject({
    email: 'new@example.test',
    ...known
  })

  const twice = savedAccounts([known, { ...known, email: 'new@example.test' }])
  writeLogin(twice.home('0'), 'new@example.test', 'user-secret', 'org-a')
  writeLogin(twice.home('1'), 'new@example.test', 'user-secret', 'org-a')
  const flags = twice.service.listAccounts().accounts.map((account) => account.needsSignIn)
  expect(flags).toEqual([true, undefined])
})

it('saves the user on sign-in and compares it when signing in again', async () => {
  const { service, settings, signInAs } = savedAccounts([{}])
  const row = () => settings().claudeManagedAccounts.find((account) => account.id === '0')
  signInAs('a@example.test', 'user-a')
  await service.reauthenticateAccount('0')
  expect(row()?.claudeUser).toEqual({ id: 'user-a', organizationUuid: 'org-a' })
  signInAs('new@example.test', 'user-a')
  await service.reauthenticateAccount('0')
  expect(row()?.email).toBe('new@example.test')
  signInAs('new@example.test', 'user-other')
  await expect(service.reauthenticateAccount('0')).rejects.toThrow()
  expect(row()?.claudeUser?.id).toBe('user-a')
})

it('checks a sign-in against a user learned while its login was being read', async () => {
  const { service, settings, signInAs, updateSettings } = savedAccounts([{}])
  signInAs('a@example.test', 'user-other')
  hooks.duringSignInRead = () =>
    updateSettings({
      claudeManagedAccounts: settings().claudeManagedAccounts.map((row) => ({ ...row, ...known }))
    })
  cleanups.push(() => (hooks.duringSignInRead = undefined))
  await expect(service.reauthenticateAccount('0')).rejects.toThrow()
  expect(settings().claudeManagedAccounts[0]).toMatchObject(known)
})
