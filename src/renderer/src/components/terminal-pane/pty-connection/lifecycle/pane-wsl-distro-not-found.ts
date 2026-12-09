import type { ProjectExecutionRuntimeResolution } from '../../../../../../shared/execution-host/project-execution-runtime'
import { terminalSpawnRepairRefusal } from '../../../../../../shared/execution-host/project-runtime-terminal-refusal'
import {
  createWslDistroNotFoundDetector,
  type WslDistroNotFoundDetector
} from '../../../../../../shared/terminal/pty/lifecycle/wsl-distro-not-found-output'
import { confirmUnregisteredWslDistro } from '@/runtime/hosts/wsl/wsl-distro-unregistered'

function wslRuntimeOf(projectRuntime: ProjectExecutionRuntimeResolution | undefined) {
  return projectRuntime?.status === 'resolved' && projectRuntime.runtime.kind === 'wsl'
    ? projectRuntime.runtime
    : null
}

/** Only a WSL-runtime pane can meet the refusal, so only it keeps its output's head. */
export function createPaneWslDistroNotFoundDetector(
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
): WslDistroNotFoundDetector | undefined {
  return wslRuntimeOf(projectRuntime) ? createWslDistroNotFoundDetector() : undefined
}

export type PaneWslDistroNotFoundExit = {
  exitCode: number
  /** The exit is this pane's own fresh spawn on this desktop, not a reattach or a remote host's. */
  freshLocalSpawn: boolean
  /** Typed input means the output may be a command the user ran, such as `wsl -d typo`. */
  inputAttempted: boolean
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
  detector: WslDistroNotFoundDetector | undefined
  reportError: (message: string) => void
  confirmUnregistered?: (distro: string) => Promise<boolean>
}

/**
 * A fresh WSL terminal whose distro was unregistered while Orca ran: wsl.exe prints its refusal and
 * exits, because the cached list still named the distro. Once main's registry read confirms it gone
 * (and forgets it), the pane gets the same refusal a known-missing distro does.
 */
export async function handlePaneWslDistroNotFoundExit(
  exit: PaneWslDistroNotFoundExit
): Promise<boolean> {
  const runtime = wslRuntimeOf(exit.projectRuntime)
  if (
    !runtime ||
    !exit.freshLocalSpawn ||
    exit.inputAttempted ||
    exit.exitCode === 0 ||
    !exit.detector?.detected()
  ) {
    return false
  }
  if (!(await (exit.confirmUnregistered ?? confirmUnregisteredWslDistro)(runtime.distro))) {
    return false
  }
  exit.reportError(
    terminalSpawnRepairRefusal({
      projectId: runtime.projectId,
      preferredRuntime: { kind: 'wsl', distro: runtime.distro },
      reason: 'wsl-distro-missing',
      source: runtime.reason,
      cacheKey: `${runtime.projectId}:repair:wsl-distro-missing:${runtime.distro}`
    })
  )
  return true
}
