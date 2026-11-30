import { access } from 'node:fs/promises'
import type { WorkspacePortProbe } from '../../shared/workspace/ports/workspace-ports'
import type { HostedWorkerThread } from '../utility-worker-host/utility-worker-host-protocol'
import { onWslDistroGateNote } from '../wsl/discovery/wsl-background-distro-gate'
import type {
  WorkerRequestTransport,
  WorkerThreadFactory
} from '../worker-threads/worker-thread-transport'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath,
  type WorkerEntryLayout
} from '../worker-threads/worker-thread-entry-path'
import { WorkerThreadRequestQueue } from '../worker-threads/worker-thread-request-queue'
import { spawnPortScanWorker } from './port-scan-worker-spawn'
import {
  PORT_SCAN_COMMAND_TIMEOUT_MS,
  PortScanCommandTimeoutError,
  type AttributedWorkspacePortRecord,
  type DarwinPortScanOperation,
  type PortScanWorkerRequest,
  type PortScanWorkerResponse
} from './port-scan-command-protocol'

// libuv spawns, /proc walks, realpaths and attribution stay off Electron main via the utility-hosted worker (#11161).

// Backstop stalled workers within the 30s user-blocking scan budget; spawn stalls are measured in the worker.
export const WORKER_STALL_GRACE_MS = 26_000
export const CALL_DEADLINE_MS = PORT_SCAN_COMMAND_TIMEOUT_MS + WORKER_STALL_GRACE_MS
// Outlast visible polling: 30s focused, stretched 4x to 120s while visible-but-unfocused
// (UNFOCUSED_POLL_SLOWDOWN); hidden windows stop polling and let this teardown expire.
export const IDLE_TEARDOWN_MS = 150_000
export const MAX_CONSECUTIVE_DEATHS = 3
// One scan issues at most three commands; anything beyond this is pile-up.
export const MAX_QUEUED_CALLS = 8

export type PortScanCommandResult = { stdout: string; spawnMs: number }
export type PortScanWorkerFactory = WorkerThreadFactory

export type WorkspacePortWorkerScanResult = {
  platform: NodeJS.Platform
  scannedAt: number
  canReconcile: boolean
  ports: AttributedWorkspacePortRecord[]
}

// Worker-unavailable errors must remain distinct from command timeouts and their backoff.
class PortScanWorkerUnavailableError extends Error {}

export function isPortScanWorkerUnavailableError(error: unknown): boolean {
  return error instanceof PortScanWorkerUnavailableError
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

/** Fail closed if the worker cannot start; never move process creation back onto main. */
export class PortScanCommandClient {
  private readonly requests: WorkerThreadRequestQueue<PortScanWorkerRequest, PortScanWorkerResponse>
  private activeWorker: WorkerRequestTransport | null = null
  private unsubscribeWslNotes: (() => void) | null = null
  private syncedProbes: readonly WorkspacePortProbe[] | null = null
  private syncedProbesVersion = 0
  private lastAttributedPorts: AttributedWorkspacePortRecord[] | null = null

  constructor(options: { workerFactory: PortScanWorkerFactory; log?: (message: string) => void }) {
    const log = options.log ?? ((message: string) => console.warn(message))
    const wrappedFactory: PortScanWorkerFactory = () => {
      const worker = options.workerFactory()
      this.syncedProbes = null
      this.lastAttributedPorts = null
      this.activeWorker = worker
      worker.on('exit', () => {
        if (this.activeWorker === worker) {
          this.activeWorker = null
          this.syncedProbes = null
          this.lastAttributedPorts = null
        }
      })
      this.ensureWslNoteForwarding()
      return worker
    }
    this.requests = new WorkerThreadRequestQueue({
      factory: wrappedFactory,
      idleTeardownMs: IDLE_TEARDOWN_MS,
      maxConsecutiveDeaths: MAX_CONSECUTIVE_DEATHS,
      // Serial dispatch prevents later request deadlines expiring during an earlier uv_spawn stall (#11161).
      queueCap: {
        maxQueuedCalls: MAX_QUEUED_CALLS,
        describeFull: (request) =>
          request.type === 'scan'
            ? 'Port scan queue is full; dropped workspace port scan.'
            : `Port scan command queue is full; dropped ${request.command}.`
      },
      createUnavailableError: (message) => new PortScanWorkerUnavailableError(message),
      // Worker stalls must not trigger command-timeout backoff.
      describeTimeout: (timeoutMs) => `Port scan probe worker stalled after ${timeoutMs}ms`,
      describeExit: (code) => `Port scan probe worker exited with code ${code}`,
      describeCrashLoop: (lastError) => `Port scan probe worker crashed repeatedly (${lastError})`,
      onUnavailable: (err) =>
        log(`[workspace-ports] probe worker unavailable. ${errorMessage(err)}`)
    })
  }

  private ensureWslNoteForwarding(): void {
    if (process.platform !== 'win32' || this.unsubscribeWslNotes) {
      return
    }
    this.unsubscribeWslNotes = onWslDistroGateNote((note) => {
      try {
        this.activeWorker?.postMessage({ type: 'wslDistroNote', ...note })
      } catch {
        // Worker exited between check and send; the next spawn starts clean.
      }
    })
  }

  async run(
    command: string,
    args: string[],
    darwinOperation?: DarwinPortScanOperation,
    linuxSocketInodes?: number[]
  ): Promise<PortScanCommandResult> {
    const response = await this.requests.dispatch(
      (id) => ({
        type: 'command',
        id,
        command,
        args,
        ...(darwinOperation ? { darwinOperation } : {}),
        ...(linuxSocketInodes ? { linuxSocketInodes } : {})
      }),
      CALL_DEADLINE_MS
    )
    if (response.type === 'scan') {
      throw new Error('Unexpected scan response for command request.')
    }
    if (response.ok) {
      return { stdout: response.stdout, spawnMs: response.spawnMs }
    }
    throw response.timedOut
      ? new PortScanCommandTimeoutError(response.error)
      : new Error(response.error)
  }

  async scanWorkspacePorts(
    worktrees: readonly WorkspacePortProbe[],
    options: { requireMetadata?: boolean } = {}
  ): Promise<WorkspacePortWorkerScanResult> {
    const dispatchScan = async (forceProbesSync: boolean): Promise<PortScanWorkerResponse> => {
      const probesChanged = forceProbesSync || !sameWorktreeProbes(this.syncedProbes, worktrees)
      let version = this.syncedProbesVersion
      let worktreesPayload: WorkspacePortProbe[] | undefined
      if (probesChanged) {
        version = ++this.syncedProbesVersion
        this.syncedProbes = worktrees
        this.lastAttributedPorts = null
        worktreesPayload = [...worktrees]
      }
      const forceFull =
        Boolean(options.requireMetadata) || probesChanged || this.lastAttributedPorts === null
      return this.requests.dispatch(
        (id) => ({
          type: 'scan',
          id,
          probesVersion: version,
          ...(worktreesPayload !== undefined ? { worktrees: worktreesPayload } : {}),
          ...(options.requireMetadata ? { requireMetadata: true } : {}),
          ...(forceFull ? { forceFull: true } : {})
        }),
        CALL_DEADLINE_MS
      )
    }

    let response = await dispatchScan(false)
    if (response.type === 'scan' && !response.ok && response.needsProbes) {
      response = await dispatchScan(true)
    }
    if (response.type !== 'scan') {
      throw new Error('Unexpected command response for workspace port scan.')
    }
    if (!response.ok) {
      throw response.timedOut
        ? new PortScanCommandTimeoutError(response.error)
        : new Error(response.error)
    }
    if (response.unchanged) {
      if (this.lastAttributedPorts === null) {
        const full = await dispatchScan(true)
        if (full.type !== 'scan' || !full.ok || full.unchanged) {
          throw new Error('Port scan worker returned unchanged without cached ports.')
        }
        this.lastAttributedPorts = full.ports
        return {
          platform: full.platform,
          scannedAt: full.scannedAt,
          canReconcile: full.canReconcile,
          ports: full.ports
        }
      }
      return {
        platform: response.platform,
        scannedAt: response.scannedAt,
        canReconcile: response.canReconcile,
        ports: this.lastAttributedPorts
      }
    }
    this.lastAttributedPorts = response.ports
    return {
      platform: response.platform,
      scannedAt: response.scannedAt,
      canReconcile: response.canReconcile,
      ports: response.ports
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const WORKER_ENTRY_FILENAME = 'port-scan-command-worker-entry.js'

export type { WorkerEntryLayout }

export function resolveWorkerEntryPath(layout: WorkerEntryLayout): string {
  return resolveWorkerThreadEntryPath(layout, WORKER_ENTRY_FILENAME)
}

let verifiedWorkerEntryPath: string | null = null

async function ensureWorkerEntryExists(): Promise<void> {
  const workerPath = resolveWorkerEntryPath(currentWorkerEntryLayout(__dirname))
  if (verifiedWorkerEntryPath === workerPath) {
    return
  }
  try {
    await access(workerPath)
    verifiedWorkerEntryPath = workerPath
  } catch {
    throw new PortScanWorkerUnavailableError(
      `Port scan command worker entry not found: ${workerPath}`
    )
  }
}

function defaultWorkerFactory(): HostedWorkerThread {
  const workerPath = resolveWorkerEntryPath(currentWorkerEntryLayout(__dirname))
  return spawnPortScanWorker(workerPath)
}

let sharedClient: PortScanCommandClient | null = null

function getSharedClient(): PortScanCommandClient {
  sharedClient ??= new PortScanCommandClient({ workerFactory: defaultWorkerFactory })
  return sharedClient
}

export async function runPortScanCommand(
  command: string,
  args: string[],
  darwinOperation?: DarwinPortScanOperation,
  linuxSocketInodes?: number[]
): Promise<PortScanCommandResult> {
  await ensureWorkerEntryExists()
  return getSharedClient().run(command, args, darwinOperation, linuxSocketInodes)
}

export async function runWorkspacePortScan(
  worktrees: readonly WorkspacePortProbe[],
  options: { requireMetadata?: boolean } = {}
): Promise<WorkspacePortWorkerScanResult> {
  await ensureWorkerEntryExists()
  return getSharedClient().scanWorkspacePorts(worktrees, options)
}
