import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { prepareClaudeLaunchAccount, withClaudeLaunchAccountPin } from './claude-launch-account'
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
