// Keep worker/client protocol free of Electron, worker_threads and child_process imports.

import type {
  WorkspacePortOwner,
  WorkspacePortProbe
} from '../../shared/workspace/ports/workspace-ports'
import type { RawListeningPort } from './local-workspace-port-scan-state'

export const PORT_SCAN_COMMAND_TIMEOUT_MS = 4_000
// The fallback watchdog must follow Node's primary execFile timeout.
export const WATCHDOG_GRACE_MS = 1_000

export type DarwinPortScanOperation = 'listeners' | 'attribution'

export type PortScanCommandRunner = (
  command: string,
  args: string[],
  darwinOperation?: DarwinPortScanOperation,
  linuxSocketInodes?: number[]
) => Promise<{ stdout: string; spawnMs: number }>

export type AttributedWorkspacePortRecord = {
  port: RawListeningPort
  owner: WorkspacePortOwner | undefined
}

export type PortScanCommandRequest = {
  type?: 'command'
  id: number
  command: string
  args: string[]
  darwinOperation?: DarwinPortScanOperation
  /** Linux only: list holders of these socket inodes from /proc instead of running command/args. */
  linuxSocketInodes?: number[]
}

export type WorkspacePortScanWorkerRequest = {
  type: 'scan'
  id: number
  probesVersion: number
  worktrees?: WorkspacePortProbe[]
  requireMetadata?: boolean
  forceFull?: boolean
}

export type WorkspacePortWslDistroNoteMessage = {
  type: 'wslDistroNote'
  kind: 'stopped' | 'woken'
  distro: string
}

export type PortScanWorkerRequest = PortScanCommandRequest | WorkspacePortScanWorkerRequest
export type PortScanWorkerIncomingMessage =
  | PortScanWorkerRequest
  | WorkspacePortWslDistroNoteMessage

export type PortScanCommandResponse =
  | { type?: 'command'; id: number; ok: true; stdout: string; spawnMs: number }
  | { type?: 'command'; id: number; ok: false; timedOut: boolean; error: string }

export type WorkspacePortScanWorkerResponse =
  | {
      type: 'scan'
      id: number
      ok: true
      unchanged: true
      platform: NodeJS.Platform
      scannedAt: number
      canReconcile: boolean
    }
  | {
      type: 'scan'
      id: number
      ok: true
      unchanged: false
      platform: NodeJS.Platform
      scannedAt: number
      canReconcile: boolean
      ports: AttributedWorkspacePortRecord[]
    }
  | {
      type: 'scan'
      id: number
      ok: false
      needsProbes?: boolean
      timedOut: boolean
      error: string
    }

export type PortScanWorkerResponse = PortScanCommandResponse | WorkspacePortScanWorkerResponse

/** Error subclasses do not survive structured clone; reconstruct this from the worker's timedOut flag. */
export class PortScanCommandTimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PortScanCommandTimeoutError'
  }
}

export function portScanCommandTimeoutMessage(command: string, timeoutMs: number): string {
  return `${command} timed out after ${timeoutMs}ms`
}

export function sameWorktreeProbes(
  previous: readonly WorkspacePortProbe[] | null,
  next: readonly WorkspacePortProbe[]
): boolean {
  if (!previous) {
    return false
  }
  if (previous === next) {
    return true
  }
  if (previous.length !== next.length) {
    return false
  }
  for (let i = 0; i < previous.length; i++) {
    const a = previous[i]
    const b = next[i]
    if (
      a.id !== b.id ||
      a.repoId !== b.repoId ||
      a.displayName !== b.displayName ||
      a.path !== b.path
    ) {
      return false
    }
  }
  return true
}
