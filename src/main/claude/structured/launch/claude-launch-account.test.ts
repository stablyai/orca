import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { ORCAD_WSL_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import {
  CLAUDE_CODE_OAUTH_TOKEN_ENV,
  followsDesktopClaudeSelection,
  prepareClaudeLaunchAccount,
  withClaudeLaunchAccountPin
} from './claude-launch-account'
import {
  claudeLaunchResumesTranscript,
  resolveClaudeStructuredLaunchHome
} from './claude-structured-launch-home'
import { mergeSessionEnvironment } from '../../../runtime/agent-session/environment/structured-session-child-env'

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

describe('prepareClaudeLaunchAccount inherited OAuth token isolation', () => {
  const managedHome = '/home/user/.local/share/orca/claude-profiles/acct-b/home'
  const systemHome = '/home/user/.claude'

  function fakeRouter(provenance: string, configDir: string): ClaudeProfileRouter {
    return {
      systemDefaultHome: () => systemHome,
      prepareLaunch: async () => ({
        provenance,
        configDir,
        envPatch: provenance.startsWith('profile:') ? { CLAUDE_CONFIG_DIR: configDir } : {}
      })
    } as unknown as ClaudeProfileRouter
  }

  it('strips inherited CLAUDE_CODE_OAUTH_TOKEN for a managed saved account while keeping proxy env', async () => {
    const env: Record<string, string> = {
      CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-account-a',
      ANTHROPIC_BASE_URL: 'https://proxy.example.test',
      ANTHROPIC_API_KEY: 'proxy-key'
    }
    const recipe = await prepareClaudeLaunchAccount(
      fakeRouter('profile:acct-b', managedHome),
      env,
      systemHome,
      false,
      { platform: 'linux' }
    )
    expect(recipe).toEqual({ route: 'managed', accountId: 'acct-b', home: managedHome })
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(env.CLAUDE_CONFIG_DIR).toBe(managedHome)
    expect(env.ANTHROPIC_BASE_URL).toBe('https://proxy.example.test')
    expect(env.ANTHROPIC_API_KEY).toBe('proxy-key')
  })

  it('strips case-variant inherited CLAUDE_CODE_OAUTH_TOKEN on Windows for a managed saved account', async () => {
    const env: Record<string, string> = {
      claude_code_oauth_token: 'sk-ant-oat-account-a'
    }
    await prepareClaudeLaunchAccount(
      fakeRouter('profile:acct-b', managedHome),
      env,
      systemHome,
      false,
      { platform: 'win32' }
    )
    expect(env.claude_code_oauth_token).toBeUndefined()
    expect(env.CLAUDE_CONFIG_DIR).toBe(managedHome)
  })

  it('keeps CLAUDE_CODE_OAUTH_TOKEN when explicitly supplied in launch overlay or on system route', async () => {
    const overlayEnv: Record<string, string> = { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-explicit' }
    await prepareClaudeLaunchAccount(
      fakeRouter('profile:acct-b', managedHome),
      overlayEnv,
      systemHome,
      false,
      { overlay: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-explicit' }, platform: 'linux' }
    )
    expect(overlayEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat-explicit')

    const systemEnv: Record<string, string> = { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-system' }
    const systemRecipe = await prepareClaudeLaunchAccount(
      fakeRouter('system', systemHome),
      systemEnv,
      systemHome,
      false,
      { platform: 'linux' }
    )
    expect(systemRecipe.route).toBe('system')
    expect(systemEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat-system')
  })

  it('forwards explicit overlay tokens through resolveClaudeStructuredLaunchHome and blocks project env tokens when scrubbed', async () => {
    const namingEnv: Record<string, string> = { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-explicit' }
    const home = await resolveClaudeStructuredLaunchHome(
      fakeRouter('profile:acct-b', managedHome),
      namingEnv,
      systemHome,
      { overlay: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-explicit' }, platform: 'linux' }
    )
    expect(home).toBe(managedHome)
    expect(namingEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat-explicit')

    const managedEnv: Record<string, string> = { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-shell' }
    await prepareClaudeLaunchAccount(
      fakeRouter('profile:acct-b', managedHome),
      managedEnv,
      systemHome,
      false,
      { platform: 'linux' }
    )
    const merged = mergeSessionEnvironment(
      { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-project', PROJECT_VAR: '1' },
      managedEnv,
      [CLAUDE_CODE_OAUTH_TOKEN_ENV],
      'linux'
    )
    expect(merged.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(merged.env.PROJECT_VAR).toBe('1')
    expect(merged.inheritedEnvToDelete).toContain(CLAUDE_CODE_OAUTH_TOKEN_ENV)

    // Windows last-alias-wins: a later nonblank alias overrides an earlier blank canonical key.
    const winKeepEnv: Record<string, string> = { claude_code_oauth_token: 'sk-ant-oat-win' }
    await resolveClaudeStructuredLaunchHome(
      fakeRouter('profile:acct-b', managedHome),
      winKeepEnv,
      systemHome,
      {
        overlay: { CLAUDE_CODE_OAUTH_TOKEN: '', claude_code_oauth_token: 'sk-ant-oat-win' },
        platform: 'win32'
      }
    )
    expect(winKeepEnv.claude_code_oauth_token).toBe('sk-ant-oat-win')

    // Conversely, a later blank alias clears an earlier nonblank alias, so inherited tokens strip.
    const winStripEnv: Record<string, string> = { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-inherited' }
    await resolveClaudeStructuredLaunchHome(
      fakeRouter('profile:acct-b', managedHome),
      winStripEnv,
      systemHome,
      {
        overlay: { claude_code_oauth_token: 'sk-ant-oat-win', CLAUDE_CODE_OAUTH_TOKEN: '' },
        platform: 'win32'
      }
    )
    expect(winStripEnv.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
  })
})
