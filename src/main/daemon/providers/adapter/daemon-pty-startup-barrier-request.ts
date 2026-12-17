import {
  ptyLaunchSupportsStartupBarrier,
  resolvePtyShellPath,
  resolveWindowsBarrierShellPath
} from '../../shell-readiness/shell-ready'
import { shellReadyMarkerComesFromLineEditor } from '../../../../shared/terminal/output/shell-ready-marker-timing'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'

export type DaemonPtyStartupBarrierRequest = {
  /** The daemon should hold the startup command until the shell's ready marker. */
  shellReadySupported: boolean
  /** Spawn options, carrying the shell-ready delivery hint older daemons need for line-editor markers. */
  opts: PtySpawnOptions
}

/** Decide, before the daemon spawns, whether this pane's startup command waits on a ready marker. */
export function resolveDaemonPtyStartupBarrier(
  opts: PtySpawnOptions,
  wslDistro: string | undefined,
  /** Resolves the Unix shell executable; the caller owns that filesystem probe. */
  resolveUnixShell: (preferredShell: string) => string
): DaemonPtyStartupBarrierRequest {
  const effectiveShellPath = !opts.command
    ? ''
    : process.platform !== 'win32'
      ? resolveUnixShell(opts.shellOverride || resolvePtyShellPath(opts.env ?? {}))
      : resolveWindowsBarrierShellPath({ wslDistro, shellOverride: opts.shellOverride })
  const immediateMarker = shellReadyMarkerComesFromLineEditor(effectiveShellPath)
  return {
    shellReadySupported: ptyLaunchSupportsStartupBarrier(effectiveShellPath),
    // Older daemons also need the existing hint to enable their ready marker.
    opts:
      opts.command && immediateMarker ? { ...opts, startupCommandDelivery: 'shell-ready' } : opts
  }
}
