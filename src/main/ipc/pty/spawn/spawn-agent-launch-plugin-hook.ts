import { PLUGIN_HOOK_SPECS } from '../../../../shared/plugins/events/plugin-hook-payloads'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { isRestoreSpawnIntent } from '../../../../shared/terminal/pty/admission/spawn-admission-contract'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { workspaceKindForWorktreeId } from '../../../../shared/agent-launch/contracts/workspace-launch-kind'
import { pluginHookWanted, runPluginHook } from '../../../plugins/hooks/plugin-hook-dispatch'
import { assertLegacyAiVaultResumeCommandAllowed } from '../../../ai-vault/structured-sessions/structured-session-ownership'
import type { AgentLaunchAttribution } from '../../../../shared/worktree/creation/launch-types'
import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { launchSourceSchema } from '../../../../shared/telemetry/schemas/telemetry-property-schemas'

type AgentSpawnArgs = AgentLaunchAttribution & {
  launchAgent?: TuiAgent
  command?: string
  env?: Record<string, string>
  worktreeId?: string
  preAllocatedHandle?: string
  telemetry?: { launch_source?: unknown }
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
  runtime: { ensureStructuredAgentSessionHost(): Promise<void> } | undefined,
  fallbackSource: 'user' | 'unknown' = 'unknown'
): Promise<Args> {
  const { launchAgent } = args
  if (
    !launchAgent ||
    !args.command ||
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
  // A setup-gated terminal runs its agent command from the environment after setup succeeds.
  const sequencedCommand = args.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  const command = sequencedCommand ?? args.command
  const launchSource = hookLaunchSource(
    args.launchSource ?? args.telemetry?.launch_source,
    fallbackSource
  )
  const decided = await runPluginHook(
    'agent.launch.before',
    PLUGIN_HOOK_SPECS['agent.launch.before'].payload,
    {
      agent: launchAgent,
      launchSource,
      ...(launchSource === 'orchestration' && args.workerDispatch
        ? { dispatchId: args.workerDispatch.dispatchId, taskId: args.workerDispatch.taskId }
        : {}),
      workspaceId: kind && kind !== 'floating' ? (args.worktreeId ?? null) : null,
      workspaceKind: kind === 'folder' ? 'folder' : kind === 'git-worktree' ? 'worktree' : null,
      ...(args.preAllocatedHandle ? { terminalId: args.preAllocatedHandle } : {}),
      command,
      env: {}
    }
  )
  if (decided.command !== command) {
    // The caller checked its own command; a plugin's must not resume a chat-owned session either.
    await assertLegacyAiVaultResumeCommandAllowed(
      decided.command,
      () => runtime?.ensureStructuredAgentSessionHost() ?? Promise.resolve()
    )
  }
  const addedKeys = Object.keys(decided.env)
  if (addedKeys.length === 0 && sequencedCommand === undefined) {
    return { ...args, command: decided.command }
  }
  const env = { ...args.env, ...decided.env }
  if (sequencedCommand !== undefined) {
    env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] = decided.command
  }
  if (addedKeys.length && process.platform === 'win32') {
    // wsl.exe imports only the variables WSLENV names.
    addWslEnvKeys(env, addedKeys)
  }
  return {
    ...args,
    command: sequencedCommand === undefined ? decided.command : args.command,
    env
  }
}

function hookLaunchSource(source: unknown, fallback: 'user' | 'unknown') {
  switch (source) {
    case undefined:
      return fallback
    case 'unknown':
    case 'user':
    case 'cli':
    case 'mobile':
    case 'orchestration':
    case 'automation':
    case 'plugin':
      return source
    default:
      // The other recognized telemetry labels name individual desktop UI surfaces.
      return launchSourceSchema.safeParse(source).success ? 'user' : 'unknown'
  }
}
