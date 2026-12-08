import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  applyStructuredChatWorkspaceTrust,
  type StructuredChatWorkspaceTrust
} from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import type { StructuredAgentLaunchPartResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { ClaudeStructuredLaunch } from './claude-structured-launch-resolution'

const IGNORE_PERSISTED_TRUST_FLAG = 'ignore-persisted-trust'

/** The child's value of a Claude env key; Windows spawns keep the first of case-folded names in
 *  sorted order. */
function childEnvValue(env: Record<string, string>, name: string): string | undefined {
  const key = Object.keys(env)
    .sort()
    .find(
      (candidate) =>
        candidate === name || (process.platform === 'win32' && candidate.toUpperCase() === name)
    )
  return key === undefined ? undefined : env[key]
}

/** The config keys the trust writer reads, as the child resolves them; Orca's own never apply. */
function claudeTrustEnv(
  cwd: string,
  env: Record<string, string>
): Record<string, string | undefined> {
  const configDir = childEnvValue(env, 'CLAUDE_CONFIG_DIR')
  return {
    ...env,
    // Claude resolves a relative config dir from its own cwd.
    CLAUDE_CONFIG_DIR: configDir ? resolve(cwd, configDir) : undefined,
    CLAUDE_CODE_CUSTOM_OAUTH_URL: childEnvValue(env, 'CLAUDE_CODE_CUSTOM_OAUTH_URL')
  }
}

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
 *  trusts that folder, so a new agent trusts it first; a reattached or tool-free one does not. */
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
    if ((Array.isArray(tools) && tools.length === 0) || ignoresPersistedTrust(resolved.launch)) {
      return resolved
    }
    const { location } = basis.record
    const beforeSpawn = async (cwd: string, env: Record<string, string>): Promise<void> => {
      const ignoreTrust = childEnvValue(env, 'CLAUDE_CODE_IGNORE_PERSISTED_TRUST')
      // Claude reads only these values as on.
      if (['1', 'true', 'yes', 'on'].includes(ignoreTrust?.trim().toLowerCase() ?? '')) {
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
        launchEnv: claudeTrustEnv(cwd, env),
        wslDistro: location.wslDistro,
        settings: trust.workspaceTrustSettings(),
        repoDecision: trust.workspaceTrustRepoDecision(location)
      })
    }
    return { ...resolved, launch: { ...resolved.launch, beforeSpawn } }
  }
}
