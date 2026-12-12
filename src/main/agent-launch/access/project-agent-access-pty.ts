import { hasAgentAccessRules } from '../../../shared/agent-accounts/access/agent-access-policy'
import { recognizeAgentLaunchCommand } from '../../../shared/agent-launch/startup/agent-command-line-intent'
import { CLAUDE_AUTH_ENV_VARS } from '../../claude-accounts/runtime-auth/environment'
import { buildInheritedLocalPtyEnvironment } from '../../providers/local-pty/local-pty-spawn-environment'
import { stripInheritedOrcaCodexHomeOverride } from '../../ipc/pty/host-env/codex-home'
import { clearProviderPtyState } from '../../ipc/pty/provider/state-cleanup'
import { assertProjectAgentAccess } from './project-agent-access'
import type { PtySpawnOptions } from '../../providers/pty/provider-contract'
import type { AgentStartupShell } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'

type PreparedAccessInput = Parameters<typeof assertPreparedPtyAgentAccess>[0]

/** Used after project defaults and all launch-option transformations. */
export function preparedPtyAgentAccess(input: Omit<PreparedAccessInput, 'env' | 'envToDelete'>) {
  return async (spawn: PtySpawnOptions, shell: AgentStartupShell): Promise<void> => {
    const checked = await assertPreparedPtyAgentAccess({
      ...input,
      command: spawn.command ?? input.command,
      env: spawn.env,
      envToDelete: spawn.envToDelete,
      shell
    })
    if (checked) {
      spawn.env = checked.env
      spawn.envToDelete = checked.envToDelete
    }
  }
}

export async function assertPreparedPtyAgentAccess(
  input: Parameters<typeof assertProjectAgentAccess>[0] & {
    envToDelete?: string[]
    selectedCodexHomePath: string | null
    skipCodexHomeEnv: boolean
    stripInheritedOrcaCodexHome: boolean
    cleanupSessionId?: string
  }
): Promise<{ env: Record<string, string>; envToDelete: string[] } | undefined> {
  try {
    if (
      !hasAgentAccessRules(input.store?.getSettings().agentAccessPolicy) ||
      !(recognizeAgentLaunchCommand(input.command)?.agent ?? input.agent)
    ) {
      await assertProjectAgentAccess(input)
      return undefined
    }
    const explicit = input.env
      ? Object.fromEntries(
          Object.entries(input.env).filter(
            (entry): entry is [string, string] => entry[1] !== undefined
          )
        )
      : undefined
    const env = buildInheritedLocalPtyEnvironment(explicit, input.envToDelete)
    if (input.skipCodexHomeEnv) {
      delete env.CODEX_HOME
      delete env.ORCA_CODEX_HOME
    } else if (input.selectedCodexHomePath) {
      env.CODEX_HOME = input.selectedCodexHomePath
      env.ORCA_CODEX_HOME = input.selectedCodexHomePath
    } else if (input.stripInheritedOrcaCodexHome) {
      stripInheritedOrcaCodexHomeOverride(env)
    }
    await assertProjectAgentAccess({ ...input, env })
    const authKeys = [
      'OPENAI_API_KEY',
      'CODEX_HOME',
      'ORCA_CODEX_HOME',
      ...CLAUDE_AUTH_ENV_VARS,
      'ANTHROPIC_CUSTOM_HEADERS',
      'CLAUDE_CODE_USE_BEDROCK',
      'CLAUDE_CODE_USE_VERTEX',
      'CLAUDE_CODE_USE_FOUNDRY'
    ]
    return {
      env,
      envToDelete: [
        ...new Set([
          ...(input.envToDelete ?? []),
          ...authKeys.filter((key) => env[key] === undefined)
        ])
      ]
    }
  } catch (error) {
    if (input.cleanupSessionId) {
      clearProviderPtyState(input.cleanupSessionId)
    }
    throw error
  }
}
