import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ClaudeProfileRouter,
  type ClaudeProfileRouterSettings
} from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { ORCAD_WSL_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import {
  followsDesktopClaudeSelection,
  prepareClaudeLaunchAccount,
  withClaudeLaunchAccountPin
} from './claude-launch-account'
import { claudeLaunchResumesTranscript } from './claude-structured-launch-home'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { SYSTEM_DEFAULT_ACCOUNT_PIN } from '../../../../shared/agent-accounts/agent-account-pin'

describe('Claude chat resume on a desktop-managed WSL host', () => {
  const savedHome = '/home/wsl/.local/share/orca/claude-profiles/previous/home'
  const managedHome = '/home/wsl/.local/share/orca/claude-profiles/selected/home'
  const systemHome = join(homedir(), '.claude')

  it('uses the desktop selection for both the probe and the restart', async () => {
    const managed = { CLAUDE_CONFIG_DIR: managedHome }
    expect((await prepareClaudeLaunchAccount(undefined, managed, savedHome, true)).home).toBe(
      managedHome
    )

    expect((await prepareClaudeLaunchAccount(undefined, {}, savedHome, true)).home).toBe(systemHome)
    expect(await withClaudeLaunchAccountPin(undefined, {}, savedHome, true)).toEqual({})
    expect((await prepareClaudeLaunchAccount(undefined, {}, savedHome)).home).toBe(savedHome)
  })

  it('keeps the saved account unless a WSL host received the desktop selection', async () => {
    const pointer = { [CLAUDE_PROFILE_POINTER_ENV]: '~/.orca/claude-profile' }
    const wslHost = { [ORCAD_WSL_HOST_ENV]: '1', WSL_DISTRO_NAME: 'Ubuntu' }
    const launchHome = async (...gate: Parameters<typeof followsDesktopClaudeSelection>) =>
      (
        await prepareClaudeLaunchAccount(
          undefined,
          {},
          savedHome,
          await followsDesktopClaudeSelection(...gate)
        )
      ).home

    expect(await launchHome(pointer, wslHost, 'linux')).toBe(systemHome)
    expect(await launchHome(undefined, wslHost, 'linux')).toBe(savedHome)
    expect(await launchHome(pointer, { WSL_DISTRO_NAME: 'Ubuntu' }, 'linux')).toBe(savedHome)
    expect(await launchHome(pointer, wslHost, 'win32')).toBe(savedHome)
  })

  it.each(['last-message', null])(
    'resumes shared history and refuses history available only under the previous account (leaf %s)',
    async (leafUuid) => {
      const input = {
        router: undefined,
        leafUuid,
        providerSessionId: 'existing-chat',
        claudeConfigDir: systemHome,
        recordHome: savedHome,
        followDesktopSelection: true
      }
      await expect(
        claudeLaunchResumesTranscript({
          ...input,
          hasTranscript: async ({ claudeConfigDir }) => claudeConfigDir === systemHome
        })
      ).resolves.toBe(true)
      await expect(
        claudeLaunchResumesTranscript({
          ...input,
          hasTranscript: async ({ claudeConfigDir }) => claudeConfigDir === savedHome
        })
      ).rejects.toThrow('claude transcript is not in the selected account')
    }
  )
})

describe('Claude launch pinned to an account System default holds', () => {
  it('runs System default instead of the configured launch directory', async () => {
    const router: Parameters<typeof prepareClaudeLaunchAccount>[0] = {
      prepareLaunch: async () => ({
        configDir: '/home/user/.claude',
        envPatch: {},
        provenance: 'system',
        pinnedAccountId: 'pinned'
      }),
      userConfigDirAsSet: () => undefined,
      systemDefaultHome: () => '/home/user/.claude'
    }
    const env: Record<string, string> = { CLAUDE_CONFIG_DIR: '/home/user/other-account' }

    const recipe = await prepareClaudeLaunchAccount(router, env, '/saved', false, {
      worktreeId: 'wt'
    })

    expect(recipe).toEqual({ route: 'system', home: '/home/user/.claude', configDir: null })
    expect(env.CLAUDE_CONFIG_DIR).toBeUndefined()
  })

  it('keeps the configured launch directory spelled as set, trailing slash included', async () => {
    const configured = new ClaudeProfileRouter({
      getSettings: (): ClaudeProfileRouterSettings => ({
        claudeManagedAccounts: [],
        activeClaudeManagedAccountId: null,
        agentStatusHooksEnabled: false,
        disabledTuiAgents: []
      }),
      dataRoot: '/data',
      env: { CLAUDE_CONFIG_DIR: ' /home/user/custom/ ' }
    })
    const router: Parameters<typeof prepareClaudeLaunchAccount>[0] = {
      prepareLaunch: async () => ({
        configDir: '/home/user/custom/',
        envPatch: {},
        provenance: 'system',
        pinnedAccountId: 'pinned'
      }),
      userConfigDirAsSet: () => configured.userConfigDirAsSet(),
      systemDefaultHome: () => '/home/user/custom'
    }
    const env: Record<string, string> = { CLAUDE_CONFIG_DIR: '/home/user/other-account' }

    const recipe = await prepareClaudeLaunchAccount(router, env, '/saved', false, {
      worktreeId: 'wt'
    })

    expect(configured.userConfigDirAsSet()).toBe('/home/user/custom/')
    expect(env.CLAUDE_CONFIG_DIR).toBe('/home/user/custom/')
    expect(recipe).toEqual({
      route: 'system',
      home: '/home/user/custom/',
      configDir: '/home/user/custom/'
    })
  })

  it('probes flags with the directory spelling the spawn uses', async () => {
    const router = new ClaudeProfileRouter({
      getSettings: (): ClaudeProfileRouterSettings => ({
        claudeManagedAccounts: [],
        activeClaudeManagedAccountId: null,
        agentStatusHooksEnabled: false,
        disabledTuiAgents: []
      }),
      dataRoot: '/data',
      env: { CLAUDE_CONFIG_DIR: '/home/user/custom/' }
    })
    installClaudeProfileRouter(router)
    try {
      const probeEnv = await withClaudeLaunchAccountPin(
        router,
        { CLAUDE_CONFIG_DIR: '/home/user/other-account' },
        '/saved',
        false,
        { worktreeId: 'wt', probedPin: SYSTEM_DEFAULT_ACCOUNT_PIN }
      )
      expect(probeEnv.CLAUDE_CONFIG_DIR).toBe('/home/user/custom/')
    } finally {
      installClaudeProfileRouter(undefined)
    }
  })
})

describe('Claude structured launch account auth', () => {
  const router = (provenance: string) => ({
    systemDefaultHome: () => '/home/user/.claude',
    userConfigDirAsSet: () => undefined,
    prepareLaunch: async () => ({
      configDir: '/homes/b',
      provenance,
      envPatch: provenance === 'system' ? {} : { CLAUDE_CONFIG_DIR: '/homes/b' }
    })
  })

  it('drops an inherited OAuth token for a saved account and keeps it for System default', async () => {
    const inherited = { CLAUDE_CODE_OAUTH_TOKEN: 'account-a', ANTHROPIC_AUTH_TOKEN: 'gateway' }
    const managedEnv = { ...inherited }
    await prepareClaudeLaunchAccount(router('profile:b'), managedEnv, '/saved')
    expect(managedEnv).toEqual({ ANTHROPIC_AUTH_TOKEN: 'gateway', CLAUDE_CONFIG_DIR: '/homes/b' })

    const systemEnv = { ...inherited }
    await prepareClaudeLaunchAccount(router('system'), systemEnv, '/saved')
    expect(systemEnv).toEqual(inherited)
  })
})
