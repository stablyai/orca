import { isBunAotExecutable } from '../../../shared/runtime/bun-compiled-executable'
import { resolveDesktopBunAotRuntimePath } from '../../../shared/runtime/desktop-bun-aot-runtime'

/** Bun AOT runtime that should host the computer sidecar, or null to fork computer-sidecar.js. */
export function resolveComputerSidecarRuntimeExec(): string | null {
  if (isBunAotExecutable()) {
    return process.execPath
  }
  // The macOS helper only authorizes a peer running out/main/computer-sidecar.js, so darwin keeps the Electron fork.
  return process.platform === 'darwin' ? null : resolveDesktopBunAotRuntimePath()
}
