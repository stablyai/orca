import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { prepareClaudeLaunchAccount } from './claude-launch-account'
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
  const router = (provenance: string, home = '/homes/b') => ({
    userHome: '/home/user',
    accountHome: () => home,
    prepareAccount: async () => home,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its presence is read.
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
