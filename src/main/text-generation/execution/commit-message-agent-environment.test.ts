import { describe, expect, it } from 'vitest'
import { prepareLocalCommitMessageAgentEnv } from './commit-message-agent-environment'

const claudeResolvers = (configDir: string) => ({
  prepareForClaudeLaunch: async () => ({
    configDir,
    envPatch: { CLAUDE_CONFIG_DIR: configDir, ORCA_CLAUDE_INJECTED_CONFIG_DIR: configDir },
    provenance: 'desktop-host-launch-env' as const
  })
})

async function preparedEnv(
  configDir: string,
  target?: { runtime?: 'host' | 'wsl'; wslDistro?: string | null }
): Promise<NodeJS.ProcessEnv> {
  const result = await prepareLocalCommitMessageAgentEnv(
    'claude',
    claudeResolvers(configDir),
    target
  )
  if (!result.ok) {
    throw new Error(result.error)
  }
  return result.env ?? {}
}

describe('prepareLocalCommitMessageAgentEnv claude accounts', () => {
  const itOnWindows = it.skipIf(process.platform !== 'win32')

  itOnWindows(
    'keeps a host launch off a guest WSL home, whose Linux path would only create an empty folder',
    async () => {
      const env = await preparedEnv('/home/u/claude')
      expect(env.CLAUDE_CONFIG_DIR).toBeUndefined()
      expect(env.ORCA_CLAUDE_INJECTED_CONFIG_DIR).toBeUndefined()
    }
  )

  itOnWindows('keeps the guest home for a launch that runs inside WSL', async () => {
    const env = await preparedEnv('/home/u/claude', { runtime: 'wsl', wslDistro: 'Ubuntu' })
    expect(env.CLAUDE_CONFIG_DIR).toBe('/home/u/claude')
  })

  it('applies a host-shaped config dir as before', async () => {
    const env = await preparedEnv('C:\\Users\\u\\.orca\\claude')
    expect(env.CLAUDE_CONFIG_DIR).toBe('C:\\Users\\u\\.orca\\claude')
  })
})
