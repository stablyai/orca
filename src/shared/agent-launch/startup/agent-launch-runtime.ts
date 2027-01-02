import type { TuiAgent } from '../catalog/tui-agent'
import type { ProjectExecutionRuntimeResolution } from '../../execution-host/project-execution-runtime'
import { isWindowsAbsolutePathLike } from '../../file-access/cross-platform-path'
import {
  isWslShellName,
  type LocalWindowsTerminalRuntimeOptions
} from '../../shell/launch/local-windows-terminal-runtime'
import { resolveStartupShell, type AgentStartupShell } from './tui-agent-startup-shell'
import { resolveLocalWindowsAgentStartupShell } from '../../shell/launch/windows-terminal-shell'
import { isWslUncPath } from '../../file-access/wsl-paths'

/** Resolve command platform and actual PTY shell once on the execution host; in-memory only. */
export type AgentLaunchRuntime = {
  /** `linux` for a WSL runtime. */
  platform: NodeJS.Platform
  /** The spawn's own PTY options; empty for a remote host, which picks its own shell. */
  pty: LocalWindowsTerminalRuntimeOptions
}

export function agentLaunchQuotingShell(runtime: AgentLaunchRuntime): AgentStartupShell {
  return resolveStartupShell(
    runtime.platform,
    resolveLocalWindowsAgentStartupShell({
      platform: runtime.platform,
      // A remote fact names no shell, which quotes for its platform's default.
      isRemote: false,
      terminalWindowsShell: runtime.pty.shellOverride
    })
  )
}

/** A local workspace's platform: its project runtime, else a `\\wsl$` path is Linux, else the host. */
export function executionRuntimePlatform(
  projectRuntime: ProjectExecutionRuntimeResolution | undefined,
  workspacePath: string | null | undefined,
  hostPlatform: NodeJS.Platform
): NodeJS.Platform {
  const kind =
    projectRuntime?.status === 'repair-required'
      ? projectRuntime.repair.preferredRuntime.kind
      : projectRuntime?.runtime.kind
  if (kind) {
    return kind === 'wsl' ? 'linux' : hostPlatform
  }
  return workspacePath && isWslUncPath(workspacePath) ? 'linux' : hostPlatform
}

/** Folder workspaces only: whether an agent launch drops the folder's runtime for the Windows shell setting. */
export function agentLaunchIgnoresFolderRuntime(
  runtime: ProjectExecutionRuntimeResolution | undefined,
  agent: TuiAgent | undefined
): boolean {
  return (
    // TEMPORARY (STA-10231): an explicit Windows host can't be told from the shipped default.
    (runtime?.status === 'resolved' && runtime.runtime.kind === 'windows-host') ||
    // TEMPORARY (STA-10251): OpenCode models can't yet be verified inside WSL.
    agent === 'opencode'
  )
}

/** A remote workspace is quoted for its own path's family; its host picks the shell. */
export function remoteExecutionPlatform(workspacePath: string): NodeJS.Platform {
  return isWindowsAbsolutePathLike(workspacePath) ? 'win32' : 'linux'
}

/** The OS a local Windows pane's agent runs on; a bare `bash` may be Git Bash or WSL, so no verdict. */
export function localAgentHostPlatform(
  platform: NodeJS.Platform,
  spawnShell: string | null | undefined
): NodeJS.Platform | null {
  if (platform !== 'win32') {
    return platform
  }
  if (isWslShellName(spawnShell ?? undefined)) {
    return 'linux'
  }
  const name = spawnShell?.trim().replaceAll('\\', '/').split('/').pop()?.toLowerCase()
  return name === 'bash.exe' || name === 'bash' ? null : platform
}
