import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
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

describe('Claude structured launch account auth', () => {
  const router = (provenance: string, home = '/homes/b') => ({
    userHome: '/home/user',
    accountHome: () => home,
    prepareAccount: async () => home,
    savedAccount: () => ({ id: 'b' }) as never,
    systemDefaultHome: () => '/home/user/.claude',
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

  it("drops the inherited OAuth token for a chat's own account", async () => {
    const home = mkdtempSync(join(tmpdir(), 'claude-bound-launch-'))
    try {
      writeFileSync(
        join(home, '.claude.json'),
        JSON.stringify({ oauthAccount: { emailAddress: 'b@example.com', accountUuid: 'b' } })
      )
      const env: Record<string, string> = {
        CLAUDE_CODE_OAUTH_TOKEN: 'account-a',
        ANTHROPIC_AUTH_TOKEN: 'gateway'
      }
      const recipe = await prepareClaudeLaunchAccount(
        router('system', home),
        env,
        '/saved',
        false,
        undefined,
        { kind: 'managed', accountId: 'b' }
      )
      expect(recipe).toEqual({ route: 'managed', accountId: 'b', home })
      expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
      expect(env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: 'gateway', CLAUDE_CONFIG_DIR: home })
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
