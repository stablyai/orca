import type { SidecarPtyBackend as SidecarBackendType } from 'pty-ts/sidecar'

// Opt-in while the backend proves out: posix only, node-pty stays the default
// everywhere and the only backend on Windows.
export function ptylibBackendEnabled(): boolean {
  return process.platform !== 'win32' && process.env.ORCA_PTY_BACKEND === 'ptylib'
}

let backendPromise: Promise<SidecarBackendType> | null = null

/** One sidecar process hosts every terminal session in the daemon. */
export function sharedPtylibBackend(): Promise<SidecarBackendType> {
  if (!backendPromise) {
    backendPromise = import('pty-ts/sidecar').then(
      ({ SidecarPtyBackend }) =>
        new SidecarPtyBackend(
          process.env.ORCA_PTYLIB_SIDECAR ? { binaryPath: process.env.ORCA_PTYLIB_SIDECAR } : {}
        )
    )
  }
  return backendPromise
}
