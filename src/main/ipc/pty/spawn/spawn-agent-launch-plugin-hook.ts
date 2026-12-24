import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import {
  LAUNCH_ARGV_MAX_ENTRIES,
  PLUGIN_HOOK_SPECS
} from '../../../../shared/plugins/events/plugin-hook-payloads'
import { isRestoreSpawnIntent } from '../../../../shared/terminal/pty/admission/spawn-admission-contract'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { workspaceKindForWorktreeId } from '../../../../shared/agent-launch/contracts/workspace-launch-kind'
import { pluginHookWanted, runPluginHook } from '../../../plugins/hooks/plugin-hook-dispatch'
import { assertLegacyAiVaultResumeCommandAllowed } from '../../../ai-vault/structured-sessions/structured-session-ownership'
import type { AgentStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { buildShellCommandFromArgv } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { launchCommandArgv } from '../../../../shared/agent-launch/startup/launch-command-argv'
import { addWslEnvKeys } from '../../../../shared/shell/wsl/wsl-env'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { isWslShellName } from '../../../../shared/shell/launch/local-windows-terminal-runtime'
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

// Why refuse: Windows PowerShell 5.1 drops an empty native argument and can re-split a quoted one.
function isUnsafePowerShellArgv(shell: AgentStartupShell | 'unknown', argv: string[]): boolean {
  return shell === 'powershell' && argv.some((arg) => arg === '' || arg.includes('"'))
}

/**
 * `agent.launch.before` at the one place every agent terminal starts (window, runtime, CLI,
 * automation, orchestration), before the spawn goes to its host, so SSH, WSL and daemon terminals
 * are decided on this Orca. Restores and resumes are not launches. Throws PluginHookDeniedError.
 */
export async function applyAgentLaunchPluginHook<Args extends AgentSpawnArgs>(
  args: Args,
  runtime: { ensureStructuredAgentSessionHost(): Promise<void> } | undefined,
  resolveShell: () => AgentStartupShell | 'unknown'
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
  const shell = resolveShell()
  const plainArgv = shell === 'unknown' ? null : launchCommandArgv(command)
  // Why drop it: an argv over the schema limit would make the chain discard every plugin change.
  const argv = plainArgv && plainArgv.length <= LAUNCH_ARGV_MAX_ENTRIES ? plainArgv : null
  const decided = await runPluginHook(
    'agent.launch.before',
    PLUGIN_HOOK_SPECS['agent.launch.before'].payload,
    {
      agent: launchAgent,
      workspaceId: kind && kind !== 'floating' ? (args.worktreeId ?? null) : null,
      workspaceKind: kind === 'folder' ? 'folder' : kind === 'git-worktree' ? 'worktree' : null,
      ...(args.preAllocatedHandle ? { terminalId: args.preAllocatedHandle } : {}),
      command,
      shell,
      ...(argv ? { argv } : {}),
      env: {}
    }
  )
  // Why command wins: a plugin that rewrote the whole line meant that line, not the old argv.
  const argvChanged =
    decided.argv !== undefined && JSON.stringify(decided.argv) !== JSON.stringify(argv)
  const finalCommand =
    decided.command === command &&
    argv &&
    argvChanged &&
    decided.argv &&
    shell !== 'unknown' &&
    !isUnsafePowerShellArgv(shell, decided.argv)
      ? buildShellCommandFromArgv(decided.argv, shell)
      : decided.command
  if (finalCommand !== command) {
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
      finalCommand,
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
  return { ...args, command: finalCommand, ...(env ? { env } : {}) }
}
