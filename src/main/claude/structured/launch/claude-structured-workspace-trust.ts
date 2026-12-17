import { stat } from 'node:fs/promises'
import { shouldPreTrustAgentWorkspace } from '../../../../shared/agent-launch/permissions/agent-workspace-trust-decision'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import {
  applyStructuredChatWorkspaceTrust,
  type StructuredChatWorkspaceTrust
} from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import type { StructuredAgentLaunchPartResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { isClaudeEnvSwitchOn } from '../../configuration/claude-env-switch'
import type { ClaudeStructuredLaunch } from './claude-structured-launch-types'

const IGNORE_PERSISTED_TRUST_FLAG = 'ignore-persisted-trust'

/** Claude started to ignore saved trust: a write would not help it and would outlast it. */
function ignoresPersistedTrust(
  launch: Pick<ClaudeStructuredLaunch, 'options' | 'prefixArgs'>
): boolean {
  return (
    Object.hasOwn(launch.options.extraArgs ?? {}, IGNORE_PERSISTED_TRUST_FLAG) ||
    (launch.prefixArgs ?? []).includes(`--${IGNORE_PERSISTED_TRUST_FLAG}`)
  )
}

/** Claude reads a folder's .claude/settings.json allow rules only once the config it runs under
 *  trusts that folder, so a new agent trusts it first; a reattached or read-only one does not. */
export function withClaudeWorkspaceTrust(
  part: StructuredAgentLaunchPartResolver<ClaudeStructuredLaunch>,
  trust: StructuredChatWorkspaceTrust | undefined
): StructuredAgentLaunchPartResolver<ClaudeStructuredLaunch> {
  if (!trust) {
    return part
  }
  return async (basis, identity) => {
    const resolved = await part(basis, identity)
    const { tools } = resolved.launch.options
    // Read-only runs (look-around and reply-only) have all tool decisions owned by Orca's SDK hook.
    if (
      basis.readOnly !== null ||
      basis.toolFree ||
      (Array.isArray(tools) && tools.length === 0) ||
      ignoresPersistedTrust(resolved.launch)
    ) {
      return resolved
    }
    const { location } = basis.record
    const beforeSpawn = async (cwd: string, env: Record<string, string>): Promise<void> => {
      await resolved.launch.beforeSpawn?.(cwd, env)
      try {
        const ignoreTrust = readEnvironmentVariable(
          env,
          'CLAUDE_CODE_IGNORE_PERSISTED_TRUST',
          process.platform
        )
        if (isClaudeEnvSwitchOn(ignoreTrust)) {
          return
        }
        const settings = trust.workspaceTrustSettings()
        const repoDecision = trust.workspaceTrustRepoDecision(location)
        if (!shouldPreTrustAgentWorkspace(settings?.agentWorkspaceTrustEnabled, repoDecision)) {
          return
        }
        // A folder gone since the start was prepared gets no agent, so it keeps no trust either.
        if (
          !(await stat(cwd).then(
            (entry) => entry.isDirectory(),
            () => false
          ))
        ) {
          return
        }
        await applyStructuredChatWorkspaceTrust('claude', {
          workspacePath: cwd,
          launchEnv: env,
          envIsComplete: true,
          wslDistro: location.wslDistro,
          settings,
          repoDecision
        })
      } catch (error) {
        console.warn(`[agent-trust] claude chat trust for ${cwd} failed`, error)
      }
    }
    return { ...resolved, launch: { ...resolved.launch, beforeSpawn } }
  }
}
