// Keep worker/client protocol free of Electron, worker_threads and child_process imports.

export const DIRECT_LINUX_PORTS =
  process.platform === 'linux' && (process.env.ORCA_LINUX_DIRECT_PORTS ?? '1') === '1'

export const PORT_SCAN_COMMAND_TIMEOUT_MS = 4_000
// The fallback watchdog must follow Node's primary execFile timeout.
export const WATCHDOG_GRACE_MS = 1_000

export type DarwinPortScanOperation = 'listeners' | 'attribution'

export type PortScanCommandRequest = {
  id: number
  command: string
  args: string[]
  darwinOperation?: DarwinPortScanOperation
  /** Monotonic deadline shared by both Stop ownership checks. */
  deadline?: number
  /** Linux only: list holders of these socket inodes from /proc instead of running command/args. */
  linuxSocketInodes?: number[]
}

export type PortScanCommandResponse =
  | { id: number; ok: true; stdout: string; spawnMs: number }
  | { id: number; ok: false; timedOut: boolean; retryListing?: boolean; error: string }

/** Error subclasses do not survive structured clone; reconstruct this from the worker's timedOut flag. */
export class PortScanCommandTimeoutError extends Error {
  constructor(
    message: string,
    readonly retryListing = false
  ) {
    super(message)
    this.name = 'PortScanCommandTimeoutError'
  }
}

export function portScanCommandTimeoutMessage(command: string, timeoutMs: number): string {
  return `${command} timed out after ${timeoutMs}ms`
}
