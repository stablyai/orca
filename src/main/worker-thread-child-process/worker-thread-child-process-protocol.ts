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
  /** Over a SharedArrayBuffer: once [0] is set, the launch is withdrawn when dequeued, whatever messages are in flight.
   * The worker claims it at dequeue by moving [0] from 0 to LAUNCH_CLAIMED, so main can tell a withdrawal came too late. */
  withdrawWhenSet?: Int32Array
  /** A child on this worker: when dequeued, the launch is withdrawn unless that child is still running here, its handle holding its pid. */
  withdrawUnlessLive?: number
  /** Windows pids bound to their creation times: when dequeued, the launch is withdrawn unless each still names that process. */
  withdrawUnlessIdentity?: readonly WindowsProcessIdentity[]
}

export type WindowsProcessIdentity = { pid: number; creationTimeMs: number }

/** withdrawWhenSet[0] once the worker has taken the launch off its queue to start it. */
export const LAUNCH_CLAIMED = 2

/** A launch bound to pid identities on a worker that can't read creation times; main may recheck and run it. */
export const WORKER_CHILD_IDENTITY_UNVERIFIABLE_CODE = 'ERR_ORCA_WORKER_IDENTITY_UNVERIFIABLE'

export type WorkerThreadProviderOwnerSpec = {
  nonce: string
  path: string
  program: string
  args: string[]
  cwd: string
  env: Record<string, string>
}

export type WorkerThreadChildRequest =
  | { type: 'spawn'; id: number; spec: WorkerThreadChildSpec }
  | { type: 'spawn-provider-owner'; id: number; spec: WorkerThreadProviderOwnerSpec }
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
