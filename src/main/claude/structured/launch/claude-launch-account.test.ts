import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { prepareClaudeLaunchAccount } from './claude-launch-account'
import { claudeLaunchResumesTranscript } from './claude-structured-launch-home'

it('only permits external recovery when the saved transcript is absent from both accounts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-transcript-account-'))
  try {
    const providerSessionId = 'abababab-abab-4bab-8bab-abababababab'
    const selectedHome = join(root, 'selected')
    const savedHome = join(root, 'previous')
    const bucket = join(savedHome, 'projects', 'fixture')
    await mkdir(bucket, { recursive: true })
    const transcript = join(bucket, `${providerSessionId}.jsonl`)
    await writeFile(transcript, '{}\n')
    const input = {
      router: undefined,
      leafUuid: 'kept-leaf',
      providerSessionId,
      claudeConfigDir: selectedHome,
      recordHome: selectedHome,
      launchedHome: savedHome,
      requireTranscript: true
    }
    await expect(claudeLaunchResumesTranscript(input)).rejects.toMatchObject({
      reason: 'historyInOtherAccount'
    })
    await expect(
      claudeLaunchResumesTranscript({ ...input, claudeConfigDir: savedHome })
    ).resolves.toBe(true)
    await rm(transcript)
    await expect(claudeLaunchResumesTranscript(input)).rejects.toMatchObject({
      reason: 'savedConversationMissing'
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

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
})
