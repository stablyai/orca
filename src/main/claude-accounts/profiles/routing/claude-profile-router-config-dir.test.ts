import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeConfigDirs } from '../../../../shared/agent-accounts/claude/claude-config-dirs'
import { CLAUDE_PROFILE_SETUP_FAILED_MESSAGE } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import {
  ClaudeAccountSelection,
  type ClaudeAccountSettings
} from '../../selection/claude-account-selection'
import { saveClaudeConfigDir } from '../../selection/claude-account-config-dir'
import { createEmptyRateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { checkClaudeConfigFolder } from '../claude-config-folder'
import { describeClaudeProfile } from '../claude-profile-paths'
import { provisionClaudeAccountProfile } from '../setup/claude-profile-setup'
import { writeClaudeProfileSource } from '../setup/claude-profile-source'
import { ClaudeProfileRouter } from './claude-profile-router'
import { installClaudeProfileRouter } from './claude-profile-installed-router'

let root: string | undefined

afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
    root = undefined
  }
})

function systemDefaultRouter(claudeConfigDirs: ClaudeConfigDirs | undefined, env = {}) {
  root ??= mkdtempSync(join(tmpdir(), 'orca-claude-router-config-dir-'))
  return new ClaudeProfileRouter({
    dataRoot: join(root, 'data'),
    userHome: join(root, 'home'),
    env,
    getSettings: () => ({
      claudeManagedAccounts: [],
      activeClaudeManagedAccountId: null,
      agentStatusHooksEnabled: false,
      disabledTuiAgents: [],
      claudeConfigDirs
    })
  })
}

describe('System default config folder', () => {
  it('launches System default with the chosen folder as the user’s own CLAUDE_CONFIG_DIR', async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-claude-router-config-dir-'))
    const personal = join(root, 'home', '.claude-personal')
    mkdirSync(personal, { recursive: true })
    const chosen = systemDefaultRouter({ systemDefault: personal }, { CLAUDE_CONFIG_DIR: '/x' })
    const env = chosen.terminalEnv()
    expect(env.CLAUDE_CONFIG_DIR).toBe(personal)
    // The shell function restores this on System default; an injected marker would hide it.
    expect(env.ORCA_CLAUDE_USER_CONFIG_DIR).toBe(personal)
    expect(env.ORCA_CLAUDE_INJECTED_CONFIG_DIR).toBeUndefined()
    expect(chosen.systemDefaultHome()).toBe(personal)
    expect((await chosen.prepareLaunch()).envPatch).toMatchObject({ CLAUDE_CONFIG_DIR: personal })
  })

  it('refuses a launch when the chosen folder is missing instead of using another', async () => {
    const router = systemDefaultRouter({ systemDefault: '/nonexistent/.claude-personal' })
    await expect(router.prepareLaunch()).rejects.toThrow()
  })
})

describe('Managed account config folder', () => {
  function managedRouter(
    runSetup: ConstructorParameters<typeof ClaudeProfileRouter>[0]['runSetup'],
    options?: {
      env?: NodeJS.ProcessEnv
      activeAccountId?: string | null
      refreshWaitMs?: number
      claudeConfigDirs?: ClaudeConfigDirs
    }
  ) {
    root = mkdtempSync(join(tmpdir(), 'orca-claude-router-config-dir-'))
    const home = join(root, 'home')
    const work = join(home, '.claude-work')
    const personal = join(home, '.claude-personal')
    mkdirSync(work, { recursive: true })
    mkdirSync(personal, { recursive: true })
    let settings: ClaudeAccountSettings = {
      claudeManagedAccounts: [
        {
          id: 'acct',
          email: 'me@example.com',
          managedAuthPath: '',
          authMethod: 'subscription-oauth',
          createdAt: 0,
          updatedAt: 0,
          lastAuthenticatedAt: 0
        }
      ],
      activeClaudeManagedAccountId: options?.activeAccountId ?? null,
      claudeConfigDirs: options?.claudeConfigDirs ?? { accounts: { acct: work } }
    }
    const store = {
      getSettings: () => settings,
      updateSettings: (patch: Partial<ClaudeAccountSettings>) => {
        settings = { ...settings, ...patch }
      }
    }
    const router = new ClaudeProfileRouter({
      dataRoot: join(root, 'data'),
      userHome: home,
      env: options?.env ?? {},
      runSetup,
      refreshWaitMs: options?.refreshWaitMs,
      getSettings: () => ({ ...settings, agentStatusHooksEnabled: false, disabledTuiAgents: [] })
    })
    return { router, store, home, work, personal, dataRoot: join(root, 'data') }
  }

  afterEach(() => installClaudeProfileRouter(undefined))

  it('runs setup again for a folder chosen while an earlier setup was still running', async () => {
    const folders: (string | undefined)[] = []
    const firstStarted = Promise.withResolvers<void>()
    const finishFirst = Promise.withResolvers<void>()
    const { router, store, work, personal } = managedRouter(async (job) => {
      folders.push(job.accountConfigDir)
      const report = { outcome: 'refused' as const, surfaces: {}, warnings: [] }
      if (folders.length === 1) {
        firstStarted.resolve()
        await finishFirst.promise
      }
      return report
    })
    const first = router.prepareAccount('acct').catch(() => null)
    await firstStarted.promise
    store.updateSettings({ claudeConfigDirs: { accounts: { acct: personal } } })
    const second = router.prepareAccount('acct').catch(() => null)
    finishFirst.resolve()
    await Promise.all([first, second])
    expect(folders).toEqual([work, personal])
  })

  it("refuses Orca's own account folders and anything holding them, even before dataRoot exists", async () => {
    const { router, dataRoot } = managedRouter(undefined)
    // Ancestor check must work before dataRoot or claude-profiles exists (e.g. /tmp -> /private/tmp).
    expect(await router.configDirs.overlapsAccountFolders(root!)).toBe(true)
    expect(await router.configDirs.overlapsAccountFolders(dataRoot)).toBe(true)
    const accountHome = router.accountHome('acct')
    mkdirSync(accountHome, { recursive: true })
    const linked = join(root!, 'home', 'link-to-account')
    symlinkSync(accountHome, linked, process.platform === 'win32' ? 'junction' : 'dir')
    expect(await router.configDirs.overlapsAccountFolders(linked)).toBe(true)
    expect(await router.configDirs.overlapsAccountFolders(join(root!, 'home'))).toBe(false)
  })

  it('validates folder choices and guards System default when the shell sets CLAUDE_CONFIG_DIR', async () => {
    const { router, store, home, personal } = managedRouter(undefined, {
      env: { CLAUDE_CONFIG_DIR: '/shell/.claude' }
    })
    installClaudeProfileRouter(router)
    const list = () => ({ accounts: [], activeAccountId: null })
    const file = join(home, 'not-a-folder')
    writeFileSync(file, 'x')

    await expect(saveClaudeConfigDir(store, list, 'acct', '~/.claude-personal')).rejects.toThrow(
      'full path'
    )
    await expect(saveClaudeConfigDir(store, list, 'acct', file)).rejects.toThrow('Not a folder')
    await expect(saveClaudeConfigDir(store, list, null, personal)).rejects.toThrow(
      'Your shell sets CLAUDE_CONFIG_DIR'
    )
    await expect(saveClaudeConfigDir(store, list, 'acct', root!)).rejects.toThrow(
      "Orca's own account folders"
    )
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const locked = join(home, '.claude-locked')
      mkdirSync(locked, { recursive: true })
      chmodSync(locked, 0o000)
      try {
        await expect(saveClaudeConfigDir(store, list, 'acct', locked)).rejects.toThrow(
          "Can't read folder"
        )
        // Mode 0400 allows listing entries but blocks traversal to settings.json.
        chmodSync(locked, 0o400)
        await expect(saveClaudeConfigDir(store, list, 'acct', locked)).rejects.toThrow(
          "Can't read folder"
        )
        chmodSync(locked, 0o500)
        expect(await checkClaudeConfigFolder(locked)).toBeNull()
      } finally {
        chmodSync(locked, 0o700)
      }
    }
  })

  it('keeps the saved folder when re-pointing the account fails without clobbering other accounts', async () => {
    const { router, store, work, personal } = managedRouter(async () => {
      // Simulate another account saving its own folder while this account's setup fails.
      store.updateSettings({
        claudeConfigDirs: {
          ...store.getSettings().claudeConfigDirs,
          accounts: {
            ...store.getSettings().claudeConfigDirs?.accounts,
            other: personal
          }
        }
      })
      return { outcome: 'refused', surfaces: {}, warnings: [] }
    })
    mkdirSync(router.accountHome('acct'), { recursive: true })
    installClaudeProfileRouter(router)
    await expect(
      saveClaudeConfigDir(store, () => ({ accounts: [], activeAccountId: null }), 'acct', personal)
    ).rejects.toThrow()
    expect(store.getSettings().claudeConfigDirs).toEqual({
      accounts: { acct: work, other: personal }
    })
  })

  it('re-points a managed account before launch when its chosen folder changed and refuses missing ones', async () => {
    const { router, store, home, work, personal, dataRoot } = managedRouter(
      (job) => provisionClaudeAccountProfile({ ...job, installHooks: null }),
      { activeAccountId: 'acct', refreshWaitMs: 0 }
    )
    const profile = describeClaudeProfile(dataRoot, 'acct', {
      executionHostId: 'local',
      runtime: 'host'
    })
    // Prepare the account initially against `work`, then mark it signed in.
    expect(
      (
        await provisionClaudeAccountProfile({
          dataRoot,
          profile,
          userHome: home,
          accountConfigDir: work,
          installHooks: null
        })
      ).outcome
    ).toBe('prepared')
    writeFileSync(
      join(profile.home, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: 'me@example.com' } })
    )
    mkdirSync(join(personal, 'skills', 'personal-skill'), { recursive: true })
    store.updateSettings({ claudeConfigDirs: { accounts: { acct: personal } } })

    const prep = await router.prepareLaunch()
    expect(prep.provenance).toBe('profile:acct')
    expect(existsSync(join(profile.home, 'skills', 'personal-skill'))).toBe(true)

    const missing = join(home, '.claude-missing')
    store.updateSettings({ claudeConfigDirs: { accounts: { acct: missing } } })
    await expect(router.prepareLaunch()).rejects.toThrow(`Folder not found: ${missing}`)
  })

  it('drops an account config folder when the account is removed and does not recreate a deleted folder', async () => {
    const { router, store, work } = managedRouter((job) =>
      provisionClaudeAccountProfile({ ...job, installHooks: null })
    )
    store.updateSettings({ claudeConfigDirs: { systemDefault: work, accounts: { acct: work } } })
    mkdirSync(router.accountHome('acct'), { recursive: true })
    const selection = new ClaudeAccountSelection(
      {
        ...store,
        updateSettingsAndFlush: async (patch, options) => {
          const settings = { ...getDefaultSettings('/fixture'), ...store.getSettings(), ...patch }
          store.updateSettings({ ...patch, ...options?.deriveUpdates?.(settings) })
          return { ...settings, ...store.getSettings() }
        }
      },
      {
        evictInactiveClaudeCache: () => {},
        refreshForClaudeAccountChange: async () => createEmptyRateLimitState()
      },
      {
        syncForCurrentSelection: async () => {},
        publishAll: async () => {},
        removeAccountFolder: async (id) => router.removeAccount(id),
        prepareAccountFolder: async (id) => {
          const home = await router.prepareAccount(id)
          return { configDir: home, readPath: home }
        },
        router
      }
    )

    await selection.remove('acct')
    expect(store.getSettings().claudeConfigDirs).toEqual({ systemDefault: work, accounts: {} })
    await router.repointAccount('acct')
    expect(existsSync(router.accountHome('acct'))).toBe(false)
  })

  it('cancels a launch setup queued behind repointAccount when account removal starts', async () => {
    let workerCalls = 0
    const repointStarted = Promise.withResolvers<void>()
    const finishRepoint = Promise.withResolvers<void>()
    const { router } = managedRouter(async () => {
      workerCalls++
      if (workerCalls === 1) {
        repointStarted.resolve()
        await finishRepoint.promise
      }
      return { outcome: 'prepared' as const, surfaces: {}, warnings: [] }
    })
    mkdirSync(router.accountHome('acct'), { recursive: true })

    const repoint = router.repointAccount('acct')
    await repointStarted.promise
    // Queue a full launch setup (`onlyIfExisting=false`) behind the running repoint setup.
    const queuedLaunch = router.prepareAccount('acct').catch(() => null)
    const removal = router.removeAccount('acct')
    finishRepoint.resolve()
    await Promise.all([repoint, queuedLaunch, removal])

    expect(workerCalls).toBe(1)
    expect(existsSync(router.accountHome('acct'))).toBe(false)
  })

  function signIn(router: ClaudeProfileRouter): void {
    mkdirSync(router.accountHome('acct'), { recursive: true })
    writeFileSync(
      join(router.accountHome('acct'), '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress: 'me@example.com' } })
    )
  }

  it('checks System default again when the selection moves to it during account setup', async () => {
    const missing = '/nonexistent/.claude-personal'
    const ctx = managedRouter(
      async () => {
        ctx.store.updateSettings({ activeClaudeManagedAccountId: null })
        return { outcome: 'prepared', surfaces: {}, warnings: [] }
      },
      { activeAccountId: 'acct' }
    )
    ctx.store.updateSettings({
      claudeConfigDirs: { systemDefault: missing, accounts: { acct: ctx.work } }
    })
    signIn(ctx.router)
    await expect(ctx.router.prepareLaunch()).rejects.toThrow(`Folder not found: ${missing}`)
  })

  it('checks a managed account again when the selection moves to it during the System default check', async () => {
    const missing = '/nonexistent/.claude-work'
    const { router, store } = managedRouter(undefined, {
      claudeConfigDirs: { accounts: { acct: missing } }
    })
    signIn(router)
    const assertUsable = router.configDirs.assertUsable.bind(router.configDirs)
    vi.spyOn(router.configDirs, 'assertUsable').mockImplementationOnce(async (accountId) => {
      store.updateSettings({ activeClaudeManagedAccountId: 'acct' })
      return assertUsable(accountId)
    })
    await expect(router.prepareLaunch()).rejects.toThrow(`Folder not found: ${missing}`)
  })

  it('treats a pending switch as changed before the shell environment resolves', async () => {
    const { router, work } = managedRouter(undefined, { claudeConfigDirs: { accounts: {} } })
    const home = router.accountHome('acct')
    mkdirSync(home, { recursive: true })
    await writeClaudeProfileSource(
      home,
      work,
      process.platform,
      {},
      { source: join(root!, 'gone') }
    )
    expect(await router.configDirs.sourceChanged('acct', home, false)).toBe(true)
    await writeClaudeProfileSource(home, work)
    expect(await router.configDirs.sourceChanged('acct', home, false)).toBe(false)
  })

  it('names the item it could not share when a folder save is refused', async () => {
    const { router, store, personal } = managedRouter(async () => ({
      outcome: 'prepared',
      switchPending: true,
      surfaces: { 'notes.md': 'failed', projects: 'failed' },
      warnings: []
    }))
    signIn(router)
    installClaudeProfileRouter(router)
    await expect(
      saveClaudeConfigDir(store, () => ({ accounts: [], activeAccountId: null }), 'acct', personal)
    ).rejects.toThrow("Can't share notes.md from the chosen folder.")
  })

  it('gives up a launch when the selection keeps moving during its checks', async () => {
    const { router, store } = managedRouter(undefined)
    signIn(router)
    vi.spyOn(router.configDirs, 'assertUsable').mockImplementation(async () => {
      const active = store.getSettings().activeClaudeManagedAccountId
      store.updateSettings({ activeClaudeManagedAccountId: active ? null : 'acct' })
    })
    await expect(router.prepareLaunch()).rejects.toThrow(CLAUDE_PROFILE_SETUP_FAILED_MESSAGE)
  })

  it('sets the account up on the restored folder after a refused save', async () => {
    const folders: (string | undefined)[] = []
    const { router, store, work, personal } = managedRouter(async (job) => {
      folders.push(job.accountConfigDir)
      return folders.length === 1
        ? { outcome: 'prepared', switchPending: true, surfaces: {}, warnings: [] }
        : { outcome: 'prepared', surfaces: {}, warnings: [] }
    })
    signIn(router)
    installClaudeProfileRouter(router)
    await expect(
      saveClaudeConfigDir(store, () => ({ accounts: [], activeAccountId: null }), 'acct', personal)
    ).rejects.toThrow()
    expect(folders).toEqual([personal, work])
  })

  it('rejects a folder save and a launch while links into the old folder remain', async () => {
    const { router, store, work, personal } = managedRouter(
      async () => ({ outcome: 'prepared', switchPending: true, surfaces: {}, warnings: [] }),
      { activeAccountId: 'acct' }
    )
    signIn(router)
    installClaudeProfileRouter(router)
    await expect(
      saveClaudeConfigDir(store, () => ({ accounts: [], activeAccountId: null }), 'acct', personal)
    ).rejects.toThrow()
    expect(store.getSettings().claudeConfigDirs).toEqual({ accounts: { acct: work } })
    await expect(router.prepareLaunch()).rejects.toThrow(CLAUDE_PROFILE_SETUP_FAILED_MESSAGE)
    // Sign-in only needs a usable folder, not a finished switch.
    await expect(router.prepareAccount('acct')).resolves.toBe(router.accountHome('acct'))
  })

  it('serializes concurrent saves for the same account so two failures restore the original folder', async () => {
    const firstSetupStarted = Promise.withResolvers<void>()
    const finishFirstSetup = Promise.withResolvers<void>()
    let calls = 0
    const { router, store, home, work, personal } = managedRouter(async () => {
      calls++
      if (calls === 1) {
        firstSetupStarted.resolve()
        await finishFirstSetup.promise
      }
      return { outcome: 'refused' as const, surfaces: {}, warnings: [] }
    })
    const third = join(home, '.claude-third')
    mkdirSync(third, { recursive: true })
    mkdirSync(router.accountHome('acct'), { recursive: true })
    installClaudeProfileRouter(router)
    const list = () => ({ accounts: [], activeAccountId: null })

    const saveB = saveClaudeConfigDir(store, list, 'acct', personal)
    await firstSetupStarted.promise
    const saveC = saveClaudeConfigDir(store, list, 'acct', third)
    finishFirstSetup.resolve()

    await expect(saveB).rejects.toThrow()
    await expect(saveC).rejects.toThrow()
    expect(store.getSettings().claudeConfigDirs).toEqual({ accounts: { acct: work } })
  })
})
