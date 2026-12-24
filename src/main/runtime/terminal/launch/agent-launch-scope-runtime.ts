import {
  agentLaunchQuotingShell,
  executionRuntimePlatform,
  remoteExecutionPlatform,
  type AgentLaunchRuntime
} from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import type { AgentStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { getRepoSshConnectionId } from '../../../../shared/execution-host/execution-host'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { isWindowsGitBashShell } from '../../../../shared/shell/launch/windows-terminal-shell'
import { getWorktreePathSettings } from '../../../ipc/worktrees/paths/worktree-logic'
import type { ProjectExecutionRuntimeResolution } from '../../../../shared/execution-host/project-execution-runtime'
import {
  resolveLocalLaunchScopeRuntime,
  resolveLocalProjectRuntimeForWorktreeId,
  resolvePlainTerminalPtyOptions,
  type LaunchScopeRuntimeStore
} from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { resolveLocalPtyOptions } from '../../../workspaces/execution-host/local-project-runtime-pty-options'
import {
  refreshGitBashPathAsync,
  warmGitBashAvailabilityCache
} from '../../../pty/shell-startup/git-bash'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import {
  agentLaunchRepairRefusal,
  PROJECT_RUNTIME_REPAIR_REQUIRED_CODE
} from '../../../../shared/execution-host/project-runtime-repair-message'
import type { TerminalCreateOptions } from './terminal-create-options'
import { resolveTerminalStartupCwd } from '../../../../shared/shell/launch/terminal-startup-cwd'
import { resolveWslSessionContext } from '../../../daemon/pty-subprocess/wsl-session-context'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'

type AgentLaunchRuntimeStore = Omit<LaunchScopeRuntimeStore, 'getSettings'> &
  Pick<RuntimeStore, 'getSettings'>

/** Quoting platform; unlike full runtime resolution, this never throws. */
export function agentLaunchPlatformForScope(
  store: LaunchScopeRuntimeStore,
  scope: TerminalWorkspaceLaunchScope
): NodeJS.Platform {
  return scope.connectionId
    ? remoteExecutionPlatform(scope.path)
    : executionRuntimePlatform(
        resolveLocalLaunchScopeRuntime(store, scope),
        scope.path,
        process.platform
      )
}

/** Apply runtime policy with UNC path authority and temporary folder/OpenCode parity exceptions below. */
export function agentLaunchProjectRuntime(
  store: LaunchScopeRuntimeStore,
  scope: TerminalWorkspaceLaunchScope,
  agent: TuiAgent | undefined
): ProjectExecutionRuntimeResolution | undefined {
  const runtime = resolveLocalLaunchScopeRuntime(store, scope)
  const onWindowsHost = runtime?.status === 'resolved' && runtime.runtime.kind === 'windows-host'
  // Folders can lack project runtime; local repositories have one.
  const mainHadNone = !resolveLocalProjectRuntimeForWorktreeId(store, scope.id)
  const pathDecides =
    // UNC cwd proves WSL execution regardless of Windows-host settings; retain beyond the temporary exceptions.
    (onWindowsHost && isWslUncPath(scope.path)) ||
    // TEMPORARY (STA-10231): an explicit Windows host can't be told from the shipped default.
    (onWindowsHost && mainHadNone) ||
    // TEMPORARY (STA-10251): OpenCode models can't yet be verified inside WSL.
    (agent === 'opencode' && mainHadNone)
  return pathDecides ? undefined : runtime
}

/** Resolve the launch runtime; report repair-required using its typed code and settings guidance. */
export function resolveAgentLaunchRuntime(
  store: AgentLaunchRuntimeStore,
  scope: TerminalWorkspaceLaunchScope,
  requestedShellOverride: string | undefined,
  agent: TuiAgent | undefined
): AgentLaunchRuntime {
  return resolveAgentLaunchRuntimeForProjectRuntime(
    store,
    scope,
    requestedShellOverride,
    scope.connectionId ? undefined : agentLaunchProjectRuntime(store, scope, agent)
  )
}

/** resolveAgentLaunchRuntime from a project runtime the caller already resolved, so a launch resolves it once. */
function resolveAgentLaunchRuntimeForProjectRuntime(
  store: AgentLaunchRuntimeStore,
  scope: TerminalWorkspaceLaunchScope,
  requestedShellOverride: string | undefined,
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
): AgentLaunchRuntime {
  if (scope.connectionId) {
    return {
      platform: remoteExecutionPlatform(scope.path),
      pty: { shellOverride: undefined, terminalWindowsWslDistro: null }
    }
  }
  // Match spawn refusal before launching, on Windows only.
  if (process.platform === 'win32' && projectRuntime?.status === 'repair-required') {
    // The launch ledger preserves refusal codes only from OrchestrationError.
    throw new OrchestrationError(
      PROJECT_RUNTIME_REPAIR_REQUIRED_CODE,
      agentLaunchRepairRefusal(projectRuntime.repair)
    )
  }
  return {
    platform: executionRuntimePlatform(projectRuntime, scope.path, process.platform),
    pty: resolveLocalPtyOptions(store.getSettings(), projectRuntime, requestedShellOverride)
  }
}

/** Resolve the launch runtime, waiting for the Git Bash probe only when a Windows-host launch can run Git Bash. */
export async function resolveTerminalAgentLaunchRuntime(
  store: AgentLaunchRuntimeStore,
  scope: TerminalWorkspaceLaunchScope,
  agent: TuiAgent,
  launch: { shellOverride?: string; launchRuntime?: AgentLaunchRuntime },
  planned: boolean
): Promise<AgentLaunchRuntime | undefined> {
  // A caller-resolved runtime already names its platform, so the project runtime is resolved only when none was given.
  const projectRuntime =
    !launch.launchRuntime && !scope.connectionId
      ? agentLaunchProjectRuntime(store, scope, agent)
      : undefined
  const platform =
    launch.launchRuntime?.platform ??
    executionRuntimePlatform(projectRuntime, scope.path, process.platform)
  const configuredShell = launch.shellOverride ?? store.getSettings().terminalWindowsShell
  // A launch that resolves to WSL never runs Git Bash, so only a Windows-host launch waits for the probe.
  if (
    process.platform === 'win32' &&
    !scope.connectionId &&
    platform === 'win32' &&
    isWindowsGitBashShell(configuredShell)
  ) {
    // A launch quoted here needs a fresh answer; one quoted by its caller keeps the answer it was quoted for.
    await (planned && !launch.launchRuntime
      ? refreshGitBashPathAsync()
      : warmGitBashAvailabilityCache())
  }
  if (launch.launchRuntime) {
    return launch.launchRuntime
  }
  return planned
    ? resolveAgentLaunchRuntimeForProjectRuntime(store, scope, launch.shellOverride, projectRuntime)
    : undefined
}

/** The local terminal runtime a launch spawns under, and the WSL distro it runs in, if any. */
export function resolveLocalLaunchRuntime(
  launch: TerminalCreateOptions,
  workspace: TerminalWorkspaceLaunchScope,
  store: RuntimeStore,
  runtime = launch.launchRuntime
) {
  // A command its caller quoted runs under the spawn's own rule; its tokens are what is searched.
  const fact = runtime ?? {
    platform: agentLaunchPlatformForScope(store, workspace),
    pty: resolvePlainTerminalPtyOptions(
      store,
      store.getSettings(),
      workspace.id,
      launch.shellOverride,
      workspace,
      launch.tabId
    )
  }
  // Where the process runs: a `\\wsl$` cwd first, then a WSL shell, as the spawn decides it.
  const wsl = resolveWslSessionContext({
    cwd: resolveTerminalStartupCwd(workspace.path, launch.cwd) ?? workspace.path,
    shellOverride: fact.pty.shellOverride,
    terminalWindowsWslDistro: fact.pty.terminalWindowsWslDistro
  })
  return { fact, wsl }
}

/** New worktrees use a configured WSL base directory, otherwise the repo filesystem. */
export function newWorktreeLaunchScope(
  repo: Repo,
  settings: Pick<GlobalSettings, 'nestWorkspaces' | 'workspaceDir'>
): TerminalWorkspaceLaunchScope {
  const base = getWorktreePathSettings(repo, settings).workspaceDir
  const connectionId = getRepoSshConnectionId(repo)
  return {
    id: repo.id,
    path: !connectionId && !isFolderRepo(repo) && isWslUncPath(base) ? base : repo.path,
    connectionId,
    repo,
    folderWorkspace: null
  }
}

/** Resolve before terminal creation; repair failure leaves worktree creation intact and quotes the failed startup for Settings shell. */
export function resolveStartupAgentLaunchRuntime(
  store: AgentLaunchRuntimeStore,
  scope: TerminalWorkspaceLaunchScope,
  agent: TuiAgent
): {
  platform: NodeJS.Platform
  shell: AgentStartupShell | undefined
  launchRuntime: AgentLaunchRuntime | Error
} {
  try {
    const launchRuntime = resolveAgentLaunchRuntime(store, scope, undefined, agent)
    return {
      platform: launchRuntime.platform,
      shell: agentLaunchQuotingShell(launchRuntime),
      launchRuntime
    }
  } catch (error) {
    return {
      platform: agentLaunchPlatformForScope(store, scope),
      shell: undefined,
      launchRuntime: error instanceof Error ? error : new Error(String(error))
    }
  }
}
