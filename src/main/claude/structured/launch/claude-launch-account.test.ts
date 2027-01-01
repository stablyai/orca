import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { claudeSpawnEnvForLaunch, prepareClaudeLaunchAccount } from './claude-launch-account'
import { claudeLaunchResumesTranscript } from './claude-structured-launch-home'

describe('Claude chat resume on a desktop-managed WSL host', () => {
  const savedHome = '/home/wsl/.local/share/orca/claude-profiles/previous/home'
  const systemHome = join(homedir(), '.claude')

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
  const router = (provenance: string) => ({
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

  it('pins custom recorded homes for routerless launches while keeping the default home unscoped', async () => {
    const customHome = join(tmpdir(), 'review-custom-home')
    const customRecipe = await prepareClaudeLaunchAccount(undefined, {}, customHome)
    expect(customRecipe).toEqual({ route: 'system', home: customHome, configDir: customHome })
    expect(claudeSpawnEnvForLaunch({}, customHome, customRecipe)).toEqual({
      CLAUDE_CONFIG_DIR: customHome
    })

    const defaultHome = join(homedir(), '.claude')
    const defaultRecipe = await prepareClaudeLaunchAccount(undefined, {}, defaultHome)
    expect(defaultRecipe).toEqual({ route: 'system', home: defaultHome, configDir: null })
    expect(claudeSpawnEnvForLaunch({}, defaultHome, defaultRecipe)).toEqual({})
  })
})
