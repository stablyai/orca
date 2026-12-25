import { PLUGIN_HOOK_SPECS } from '../../../../shared/plugins/events/plugin-hook-payloads'
import {
  hookEntryRunsFor,
  type AgentLaunchKind,
  type PluginHookContribution
} from '../../../../shared/plugins/contributions/plugin-hook-contribution'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { workspaceKindForWorktreeId } from '../../../../shared/agent-launch/contracts/workspace-launch-kind'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { pluginHookWanted, runPluginHook } from '../../../plugins/hooks/plugin-hook-dispatch'
import { assertLegacyAiVaultResumeCommandAllowed } from '../../../ai-vault/structured-sessions/structured-session-ownership'
import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { isWslShellName } from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import { getWslContextFromWorktreeId } from '../../../providers/local-pty/local-pty-launch-context'
import { getProvider } from '../provider/registry'

type AgentSpawnArgs = {
  launchAgent?: TuiAgent
  command?: string
  cwd?: string
  shellOverride?: string
  connectionId?: string | null
  env?: Record<string, string>
  worktreeId?: string
  preAllocatedHandle?: string
  sessionId?: string
  spawnIntent?: unknown
  resumeOrigin?: unknown
  resumeProviderSession?: unknown
}

/** `restore` = a session Orca saved for this pane (`resumeOrigin: 'saved'`, or an automatic restore);
 *  `resume` = any other start of an earlier session. Not `spawnIntent`: `user-resume` is also an
 *  admission priority sent for a fresh start (restarting a pane without a provider session). */
function launchKindOf(args: AgentSpawnArgs): AgentLaunchKind {
  if (args.resumeOrigin === 'saved' || args.spawnIntent === 'automatic-restore') {
    return 'restore'
  }
  return args.resumeOrigin !== undefined || args.resumeProviderSession !== undefined
    ? 'resume'
    : 'new'
}

/** A resume or restore naming a session its host still runs only reattaches: no process starts. An
 *  unanswered probe (no provider for the host, or no probe) counts as a start. */
async function reattachesLiveSession(args: AgentSpawnArgs): Promise<boolean> {
  if (!args.sessionId) {
    return false
  }
  try {
    const provider = getProvider(getConnectionExecutionHostId(args.connectionId))
    return (await provider.probePtyLiveness?.(args.sessionId)) === true
  } catch {
    return false
  }
}

/**
 * `agent.launch.before` at the one place every agent terminal starts (window, runtime, CLI,
 * automation, orchestration), before the spawn goes to its host, so SSH, WSL and daemon terminals
 * are decided on this Orca. Resumes and restores wait only on plugins that opted into them, are
 * skipped when they only reattach, and keep Orca's own command. Throws PluginHookDeniedError.
 */
export async function applyAgentLaunchPluginHook<Args extends AgentSpawnArgs>(
  args: Args,
  runtime: { ensureStructuredAgentSessionHost(): Promise<void> } | undefined
): Promise<Args> {
  const { launchAgent, command } = args
  const launchKind = launchKindOf(args)
  const match = (hook: PluginHookContribution): boolean =>
    hookEntryRunsFor(hook, 'agent.launch.before', { launchKind })
  if (!launchAgent || !command || !pluginHookWanted('agent.launch.before', match)) {
    return args
  }
  if (launchKind !== 'new' && (await reattachesLiveSession(args))) {
    return args
  }
  // A teammate's own workspace is the kind of the Home it runs in; the hook runner names it so.
  const kind = args.worktreeId
    ? workspaceKindForWorktreeId(physicalWorkspaceOf(args.worktreeId))
    : null
  const decided = await runPluginHook(
    'agent.launch.before',
    PLUGIN_HOOK_SPECS['agent.launch.before'].payload,
    {
      agent: launchAgent,
      workspaceId: kind && kind !== 'floating' ? (args.worktreeId ?? null) : null,
      workspaceKind: kind === 'folder' ? 'folder' : kind === 'git-worktree' ? 'worktree' : null,
      ...(args.preAllocatedHandle ? { terminalId: args.preAllocatedHandle } : {}),
      command,
      launchKind,
      env: {}
    },
    match
  )
  // On a resume or restore the chain keeps `command` fixed (PLUGIN_HOOK_SPECS frozen).
  if (decided.command !== command) {
    // The caller checked its own command; a plugin's must not resume a chat-owned session either.
    const isKnownWsl =
      process.platform === 'win32' &&
      (Boolean(args.worktreeId && getWslContextFromWorktreeId(args.worktreeId)) ||
        isWslShellName(args.shellOverride) ||
        Boolean(args.cwd && isWslUncPath(args.cwd)))
    const fallbackCwd = args.worktreeId
      ? splitWorktreeIdForFilesystem(physicalWorkspaceOf(args.worktreeId))?.worktreePath
      : undefined
    const scope = args.connectionId
      ? { remote: true }
      : isKnownWsl || !args.cwd || isWslUncPath(args.cwd)
        ? undefined
        : {
            cwd: args.cwd,
            missingCwdFallback: fallbackCwd && !isWslUncPath(fallbackCwd) ? fallbackCwd : null,
            ...(process.platform !== 'win32' ? { wslDistro: null } : {})
          }
    await assertLegacyAiVaultResumeCommandAllowed(
      decided.command,
      () => runtime?.ensureStructuredAgentSessionHost() ?? Promise.resolve(),
      scope
    )
  }
  const addedKeys = Object.keys(decided.env)
  const env = addedKeys.length > 0 ? { ...args.env, ...decided.env } : undefined
  if (env && process.platform === 'win32') {
    // wsl.exe imports only the variables WSLENV names.
    addWslEnvKeys(env, addedKeys)
  }
  return { ...args, command: decided.command, ...(env ? { env } : {}) }
}
