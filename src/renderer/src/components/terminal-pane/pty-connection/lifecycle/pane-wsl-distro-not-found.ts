import type { ProjectExecutionRuntimeResolution } from '../../../../../../shared/execution-host/project-execution-runtime'
import { terminalSpawnRepairRefusal } from '../../../../../../shared/execution-host/project-runtime-terminal-refusal'
import type { WslDistroNotFoundDetector } from '../../../../../../shared/terminal/pty/lifecycle/wsl-distro-not-found-output'
import { forgetUnregisteredWslDistro } from '@/runtime/hosts/wsl/wsl-distro-unregistered'

export type PaneWslDistroNotFoundExit = {
  exitCode: number
  /** The exit is this pane's own fresh spawn on this desktop, not a reattach or a remote host's. */
  freshLocalSpawn: boolean
  projectRuntime: ProjectExecutionRuntimeResolution | undefined
  detector: WslDistroNotFoundDetector | undefined
  reportError: (message: string) => void
  forgetDistro?: (distro: string) => Promise<void>
}

/**
 * A fresh WSL terminal whose distro was unregistered while Orca ran: wsl.exe prints its refusal
 * and exits, because the cached distro list still named it. Show the same refusal a known-missing
 * distro gets, and drop the distro from the cached list so the next terminal is refused up front.
 */
export function handlePaneWslDistroNotFoundExit(exit: PaneWslDistroNotFoundExit): boolean {
  const runtime =
    exit.projectRuntime?.status === 'resolved' && exit.projectRuntime.runtime.kind === 'wsl'
      ? exit.projectRuntime.runtime
      : null
  if (!runtime || !exit.freshLocalSpawn || exit.exitCode === 0 || !exit.detector?.detected()) {
    return false
  }
  void (exit.forgetDistro ?? forgetUnregisteredWslDistro)(runtime.distro)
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
