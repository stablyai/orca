import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { ORCAD_WSL_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import {
  followsDesktopClaudeSelection,
  prepareClaudeLaunchAccount,
  withClaudeLaunchAccountPin
} from './claude-launch-account'
import { claudeLaunchResumesTranscript } from './claude-structured-launch-home'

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
})
