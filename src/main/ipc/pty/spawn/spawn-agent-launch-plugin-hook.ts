import { PLUGIN_HOOK_SPECS, pluginHookModelId } from '#shared/plugins/events/plugin-hook-payloads'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { isRestoreSpawnIntent } from '../../../../shared/terminal/pty/admission/spawn-admission-contract'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { workspaceKindForWorktreeId } from '../../../../shared/agent-launch/contracts/workspace-launch-kind'
import { pluginHookWanted, runPluginHook } from '../../../plugins/hooks/plugin-hook-dispatch'
import { assertLegacyAiVaultResumeCommandAllowed } from '../../../ai-vault/structured-sessions/structured-session-ownership'
import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { isWslShellName } from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import type { ChatHostRuntime } from '../../../runtime/session-tabs/chat/structured-chat-host-contract'
import { getWslContextFromWorktreeId } from '../../../providers/local-pty/local-pty-launch-context'

type AgentSpawnArgs = {
  launchAgent?: TuiAgent
  command?: string
  cwd?: string
  shellOverride?: string
  connectionId?: string | null
  env?: Record<string, string>
  worktreeId?: string
  preAllocatedHandle?: string
  spawnIntent?: unknown
  resumeOrigin?: unknown
  resumeProviderSession?: unknown
}

/**
 * `agent.launch.before` at the one place every agent terminal starts (window, runtime, CLI,
 * automation, orchestration), before the spawn goes to its host, so SSH, WSL and daemon terminals
 * are decided on this Orca. Restores and resumes are not launches. Throws PluginHookDeniedError.
 */
export async function applyAgentLaunchPluginHook<Args extends AgentSpawnArgs>(
  args: Args,
  runtime: ChatHostRuntime | undefined,
  requestedModel?: string | boolean
): Promise<Args> {
  const { launchAgent, command } = args
  if (
    !launchAgent ||
    !command ||
    isRestoreSpawnIntent(args.spawnIntent) ||
    args.resumeOrigin !== undefined ||
    args.resumeProviderSession !== undefined ||
    !pluginHookWanted('agent.launch.before')
  ) {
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
      modelId: pluginHookModelId(requestedModel),
      workspaceId: kind && kind !== 'floating' ? (args.worktreeId ?? null) : null,
      workspaceKind: kind === 'folder' ? 'folder' : kind === 'git-worktree' ? 'worktree' : null,
      ...(args.preAllocatedHandle ? { terminalId: args.preAllocatedHandle } : {}),
      command,
      env: {}
    }
  )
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
      () => runtime?.parts.chatHost.ensureStructuredAgentSessionHost() ?? Promise.resolve(),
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
