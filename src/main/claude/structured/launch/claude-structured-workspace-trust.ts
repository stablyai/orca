import { stat } from 'node:fs/promises'
import { shouldPreTrustAgentWorkspace } from '#shared/agent-launch/permissions/agent-workspace-trust-decision'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import {
  applyStructuredChatWorkspaceTrust,
  type StructuredChatWorkspaceTrust
} from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import type { StructuredAgentLaunchPartResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { isClaudeWorkspaceTrusted } from '../../configuration/claude-folder-trust-file'
import { resolveLocalClaudeTrustConfigAsync } from '../../configuration/claude-folder-trust-file-async'
import { resolveClaudeGitTrustRoot } from '../../configuration/claude-git-trust-root'
import type { ClaudeStreamJsonConnection } from '../../claude-stream-json-connection'
import type { ClaudeSpawnOverride, ClaudeStructuredLaunch } from './claude-structured-launch-types'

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

function envIgnoresPersistedTrust(env: Record<string, string>): boolean {
  const value = readEnvironmentVariable(env, 'CLAUDE_CODE_IGNORE_PERSISTED_TRUST', process.platform)
  // Claude reads only these values as on.
  return ['1', 'true', 'yes', 'on'].includes(value?.trim().toLowerCase() ?? '')
}

async function claudeTrustsFolder(
  cwd: string,
  env: Record<string, string>,
  wslDistro: string | null
): Promise<boolean> {
  const target = await resolveLocalClaudeTrustConfigAsync({
    workspacePath: cwd,
    env,
    claudeAuth: null,
    wslDistro
  })
  if (!target) {
    return false
  }
  const gitRoot = await resolveClaudeGitTrustRoot(cwd)
  return isClaudeWorkspaceTrusted(target, cwd, gitRoot ? [gitRoot] : [])
}

/** The SDK never shows Claude's trust prompt, so an untrusted folder's hooks, helpers and MCP
 *  servers would run unasked; only the user's own settings load instead. */
const untrustedFolderOverride = (): ClaudeSpawnOverride => ({ settingSources: ['user'] })

/** The one note a chat shows when its agent started without the folder's own settings. */
export function noteClaudeFolderUntrusted(session: {
  connection: Pick<ClaudeStreamJsonConnection, 'settingSources'>
  events: StructuredAgentSessionEventSink | undefined
}): void {
  const { settingSources } = session.connection
  if (!settingSources || settingSources.includes('project')) {
    return
  }
  session.events?.appendItem(
    { provider: 'orca', clientMessageId: 'claude-folder-untrusted' },
    {
      kind: 'status',
      tone: 'neutral',
      text: 'This folder isn\u2019t trusted, so its project settings, hooks, skills and MCP servers were not loaded. To trust it, run Claude in a terminal here and accept the prompt, then start a new chat.'
    },
    { turnScope: { kind: 'thread' } }
  )
  session.events?.publish()
}

/** Claude reads a folder's .claude/settings.json allow rules only once the config it runs under
 *  trusts that folder, so a new agent trusts it first; a reattached or read-only one does not.
 *  With automatic trust off, every new agent in a folder Claude doesn't trust skips its settings. */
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
    const takesNoTrust =
      basis.readOnly !== null || basis.toolFree || (Array.isArray(tools) && tools.length === 0)
    const { location } = basis.record
    const beforeSpawn = async (
      cwd: string,
      env: Record<string, string>
    ): Promise<ClaudeSpawnOverride | void> => {
      let preTrusts = false
      try {
        const ignoresTrust = ignoresPersistedTrust(resolved.launch) || envIgnoresPersistedTrust(env)
        const settings = trust.workspaceTrustSettings()
        const repoDecision = trust.workspaceTrustRepoDecision(location)
        preTrusts = shouldPreTrustAgentWorkspace(settings?.agentWorkspaceTrustEnabled, repoDecision)
        if (!preTrusts) {
          return !ignoresTrust && (await claudeTrustsFolder(cwd, env, location.wslDistro))
            ? undefined
            : untrustedFolderOverride()
        }
        if (takesNoTrust || ignoresTrust) {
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
        // Reached with automatic trust off, or with the choice unread: load nothing unasked.
        if (!preTrusts) {
          return untrustedFolderOverride()
        }
      }
    }
    return { ...resolved, launch: { ...resolved.launch, beforeSpawn } }
  }
}
