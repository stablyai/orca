import type { WorkerThreadChildPort } from './worker-thread-child-process-server'
import type { WindowsPowerShellImplementation } from '../providers/shell-launch/windows/powershell'
import type { RegistryPathRead } from '../pty/environment/windows-path-registry-fallback'

export type DiscoveryQuery =
  | { kind: 'identity'; pid: number }
  | { kind: 'shell'; shell: string; implementation?: WindowsPowerShellImplementation }
  | { kind: 'registry' }
export type DiscoveryResult =
  | { kind: 'identity'; born: number | null }
  | { kind: 'shell'; shell: string; gitBashPath: string | null; fallback: string | null }
  | { kind: 'registry'; reads: RegistryPathRead[] }

// Types only: a constant shared at runtime would pull a server chunk into the worker.
export type HelperPing = 'helper-ping'
export type HelperPong = 'helper-pong'

export type WorkerThreadGitEnvRecipe = {
  optionalLocksDisabled?: true
  nonInteractive?: true
  untranslatedOutput?: true
}

/** Structured-clone-safe subset of ProcessSpec; stdio is always three pipes. */
export type WorkerThreadChildSpec = {
  program: string
  args: string[]
  cwd?: string
  env?: Record<string, string | undefined>
  /** Applied on the worker's live SHARE_ENV process.env when `env` is omitted. */
  gitEnvRecipe?: WorkerThreadGitEnvRecipe
  terminationBarrier?: true
  terminationGraceMs?: number
  boundOutputAfterExit?: true
  overlappedStderr?: true
  /** Kills a child still running this long after its creation; time spent queued does not count. */
  runTimeoutMs?: number
  treeRoot?: { id?: number; pid: number; creationTimeMs?: number | null; createdBefore?: number }
}

export type WorkerThreadProviderOwnerAdmission = {
  attemptId: string
  deadlineAtEpochMs: number
  /** Shared process-wide monotonic deadline (`process.hrtime.bigint()`) as a canonical decimal string. */
  deadlineHrtimeNs?: string
  canonicalCwd: string
}

export type WorkerThreadProviderOwnerSpec = {
  nonce: string
  path: string
  program: string
  args: string[]
  cwd: string
  env: Record<string, string>
  storageAdmission?: WorkerThreadProviderOwnerAdmission
}

export type WorkerThreadChildRequest =
  | { type: 'discover'; id: number; query: DiscoveryQuery; deadlineAt: number }
  | { type: 'cancel-discover'; id: number }
  | { type: 'spawn'; id: number; spec: WorkerThreadChildSpec }
  | { type: 'spawn-provider-owner'; id: number; spec: WorkerThreadProviderOwnerSpec }
  | { type: 'cancel-provider-owner'; id: number }
  | { type: 'stdin-write'; id: number; data: string | Uint8Array }
  | { type: 'stdin-end'; id: number }
  | { type: 'output-consumed'; id: number; bytes: number }
  | { type: 'stop-owned-group'; id: number }
  // Sent only for a close marked 'retained'.
  | { type: 'release'; id: number }
  | { type: 'kill'; id: number; signal?: NodeJS.Signals }
  // Drops a spawn still queued behind other launches; ignored once the process exists.
  | { type: 'cancel-spawn'; id: number }
  // The reader stopped; the worker drains the pipes itself instead of forwarding them.
  | { type: 'discard-output'; id: number; stream?: 'stdout' | 'stderr' }

/** Node's errno fields survive the hop so callers can classify spawn failures (spawn ENOENT). */
export type WorkerThreadChildErrorPayload = {
  message: string
  code?: string
  errno?: number
  syscall?: string
  path?: string
}

export type WorkerThreadServerEvent =
  | WorkerThreadChildEvent
  | { type: 'discovered'; id: number; result?: DiscoveryResult }

export type WorkerThreadChildEvent =
  // Posted once the server listens, before it handles any request: a worker lost before it ran nothing.
  | { type: 'ready' }
  // Posted in the same turn the process is created, so a worker lost after that still reported the pid and Windows creation time.
  | { type: 'spawn'; id: number; pid: number | undefined; creationTimeMs?: number | null }
  | { type: 'group-terminated'; id: number }
  // Emitted when a worker-owned group stop finishes without proving every member exited.
  | { type: 'group-stop-unverified'; id: number }
  // Structured clone turns a Buffer into a plain Uint8Array.
  | { type: 'stdout' | 'stderr'; id: number; chunk: Uint8Array }
  // 'spawn-error': process creation threw, so no exit or close will follow.
  | { type: 'error' | 'spawn-error'; id: number; error: WorkerThreadChildErrorPayload }
  | { type: 'exit'; id: number; code: number | null; signal: NodeJS.Signals | null }
  | { type: 'provider-owner-spawned'; id: number; pid: number }
  | { type: 'provider-owner-exit'; id: number }
  | { type: 'provider-owner-error'; id: number; error: WorkerThreadChildErrorPayload }
  // 'retained': the worker still tracks the child (an owned POSIX group) until main sends 'release'.
  | {
      type: 'close'
      id: number
      code: number | null
      signal: NodeJS.Signals | null
      retained?: true
    }

type Discover = Extract<WorkerThreadChildRequest, { type: 'discover' }>

export function discoveryQueue(port: WorkerThreadChildPort) {
  const pending = new Map<number, Discover>()
  let scheduled = false
  const next = (): void => {
    const request = pending.values().next().value
    if (!request) {
      scheduled = false
      return
    }
    const { id, query, deadlineAt } = request
    const active = (): boolean => pending.has(id) && Date.now() < deadlineAt
    const run = async (): Promise<DiscoveryResult | undefined> => {
      if (!active()) {
        return
      }
      if (query.kind === 'identity') {
        const table = await import('../windows/windows-process-table.js')
        return active()
          ? { kind: 'identity', born: table.readWindowsProcessCreationTime(query.pid) }
          : undefined
      }
      if (query.kind === 'shell') {
        const { selectWindowsShell } =
          await import('../shell-environment/windows-shell-path-hydration.js')
        return active() ? selectWindowsShell(query) : undefined
      }
      const { readRegistryHives } = await import('../pty/environment/windows-environment-path.js')
      return active()
        ? { kind: 'registry', reads: await readRegistryHives(process.env, ';') }
        : undefined
    }
    const finish = (result?: DiscoveryResult): void => {
      if (active()) {
        port.postMessage({ type: 'discovered', id, result })
      }
      pending.delete(id)
      setImmediate(next)
    }
    void run().then(finish, () => finish())
  }
  return (request: Discover | { type: 'cancel-discover'; id: number }): void => {
    if (request.type === 'cancel-discover') {
      pending.delete(request.id)
    } else {
      pending.set(request.id, request)
      if (!scheduled) {
        scheduled = true
        setImmediate(next)
      }
    }
  }
}
