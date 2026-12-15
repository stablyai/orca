import { describe, expect, it } from 'vitest'
import {
  prepareLocalCommitMessageAgentEnv,
  type CommitMessageAgentEnvironmentResolvers,
  type CommitMessageAgentRuntimeTarget
} from './commit-message-agent-environment'

const WSL_CONFIG_DIR = '/home/user/.local/share/orca/claude-profiles/wsl-account/home'
const HOST_CONFIG_DIR =
  'C:\\Users\\user\\AppData\\Roaming\\orca\\claude-profiles\\host-account\\home'

/** Mirrors the desktop resolvers: an untargeted call follows the account policy, here WSL. */
function accountPolicyResolvers(): CommitMessageAgentEnvironmentResolvers {
  const isWsl = (target?: CommitMessageAgentRuntimeTarget): boolean =>
    target === undefined || target.runtime === 'wsl'
  return {
    resolveBaseEnvironment: async () => ({ PATH: 'C:\\Windows' }),
    prepareForClaudeLaunch: async (target) => {
      const configDir = isWsl(target) ? WSL_CONFIG_DIR : HOST_CONFIG_DIR
      return {
        configDir,
        envPatch: { CLAUDE_CONFIG_DIR: configDir },
        provenance: isWsl(target) ? 'wsl-profile' : 'host-profile'
      }
    },
    prepareForCodexLaunch: async (target) =>
      isWsl(target)
        ? '\\\\wsl.localhost\\Ubuntu\\home\\user\\.local\\share\\orca\\codex-home'
        : 'C:\\Users\\user\\AppData\\Roaming\\orca\\codex-runtime-home\\host-account'
  }
}

describe('prepareLocalCommitMessageAgentEnv', () => {
  it('gives an untargeted (host binary) Claude launch the host account, never the WSL one', async () => {
    const prepared = await prepareLocalCommitMessageAgentEnv('claude', accountPolicyResolvers())

    expect(prepared).toMatchObject({ ok: true })
    const env = prepared.ok ? prepared.env : undefined
    expect(env?.CLAUDE_CONFIG_DIR).toBe(HOST_CONFIG_DIR)
  })

  it('gives an untargeted Codex launch the host-selected account home', async () => {
    const prepared = await prepareLocalCommitMessageAgentEnv('codex', accountPolicyResolvers())

    const env = prepared.ok ? prepared.env : undefined
    expect(env?.CODEX_HOME).toBe(
      'C:\\Users\\user\\AppData\\Roaming\\orca\\codex-runtime-home\\host-account'
    )
  })

  it('keeps the WSL account for a launch that runs in WSL', async () => {
    const prepared = await prepareLocalCommitMessageAgentEnv('claude', accountPolicyResolvers(), {
      runtime: 'wsl',
      wslDistro: 'Ubuntu'
    })

    const env = prepared.ok ? prepared.env : undefined
    expect(env?.CLAUDE_CONFIG_DIR).toBe(WSL_CONFIG_DIR)
  })
})
