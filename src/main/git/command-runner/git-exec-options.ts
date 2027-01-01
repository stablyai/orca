// Keeps git output far below V8's maximum string length, past which building the string throws.
export const DEFAULT_GIT_MAX_BUFFER = 10 * 1024 * 1024

import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'

export type GitExecOptions = {
  cwd: string
  encoding?: BufferEncoding | 'buffer'
  maxBuffer?: number
  /** Retain the output tail and accept exit-0 commands whose stdout/stderr exceeds maxBuffer. */
  allowTruncatedOutput?: boolean
  timeout?: number
  /** Disable child timeout (`timeoutMs: null`) for admitted lock owners using `terminationBarrier`. */
  noTimeout?: true
  /** Overrides only the default read deadline in tests; explicit timeout still wins. */
  timeoutMsForTest?: number
  stdin?: string
  env?: NodeJS.ProcessEnv
  /** Set GIT_OPTIONAL_LOCKS=0 without copying process.env on main when `env` is omitted (defaults true for reads). */
  optionalLocksDisabled?: boolean
  signal?: AbortSignal
  /** Cancels the fetch lock and admission waits only; a running child still finishes. */
  admissionSignal?: AbortSignal
  /** Rechecks owner eligibility after admission, before starting the child. */
  canStart?: () => boolean
  /** Recheck just before dispatch to the spawn host, allowing a worker launch on POSIX. */
  canDispatch?: () => boolean
  /** Like canStart, awaited once admitted; it must not run Git itself, which could wait on this slot. */
  beforeStart?: () => Promise<boolean>
  wslDistro?: string
  wslCheckpointIdentity?: boolean
  /** Writes only a private index and objects, so it must not hold up other actions in the checkout. */
  privateIndexOnly?: boolean
  /** Runs the host's Git even in a WSL-runtime project (local-git-runtime-route.ts); say why. */
  hostGit?: true
  preferWslDirectGit?: boolean
  useConfiguredSshCommandForNetwork?: boolean
  terminationBarrier?: boolean | 'wait-for-posix-group'
  /** POSIX, without terminationBarrier: wait between SIGTERM and SIGKILL, for a writer that must remove its lock files. */
  terminationGraceMs?: number
  observeChildTermination?: (terminated: Promise<void>, writes: boolean) => void
  /** Resolves only when the full process tree is proven exited (never on Windows root-only fallback). */
  observeTreeTermination?: (verified: Promise<void>) => void
  /** Observes the Git runtime selected for each capture attempt, including retries. */
  observeGitRuntime?: (runsIn: string) => void
  /** Scheduler priority for this child; status is the safe default. */
  admissionTier?: GitAdmissionTier
  /** gitExecFileAsync only. Excludes scheduler waits from a shared deadline. */
  observeQueueWait?: (ms: number) => void
  /** gitExecFileAsync only. Recompute the budget after preparation, before each spawn. */
  timeoutForAttempt?: () => number
  /** Keeps the repo's own core.fsmonitor on a background read; only once its daemon is known to run. */
  useConfiguredFsmonitor?: true
  /** File materialization during worktree creation has a separate concurrency budget. */
  admissionClass?: 'checkout'
  /** Skips general admission; only for a caller that bounds its own concurrency (worktree deletes). */
  admissionExempt?: true
  /** Native macOS deletion spawns use the shared process worker. */
  spawnOnWorkerThread?: boolean
  /** Observe stderr without changing capture/errors; incompatible with terminationBarrier. */
  onStderr?: (chunk: string) => void
}

export type GitBufferExecOptions = {
  cwd: string
  maxBuffer?: number
  timeout?: number
  timeoutMsForTest?: number
  env?: NodeJS.ProcessEnv
  wslDistro?: string
  preferWslDirectGit?: boolean
  admissionTier?: GitAdmissionTier
  signal?: AbortSignal
  stdin?: string
}

/** Result of a streamed git command; `stoppedEarly` is true when onStdout asked to stop before the child exited. */
export type GitStreamResult = { stoppedEarly: boolean; stderr: string }

export type GitStreamOptions = {
  cwd: string
  env?: NodeJS.ProcessEnv
  /** Set GIT_OPTIONAL_LOCKS=0 without copying process.env on main when `env` is omitted (defaults true for reads). */
  optionalLocksDisabled?: boolean
  wslDistro?: string
  /** Runs the host's Git even in a WSL-runtime project (local-git-runtime-route.ts); say why. */
  hostGit?: true
  preferWslDirectGit?: boolean
  signal?: AbortSignal
  /** Byte backstop; defaults to DEFAULT_GIT_MAX_BUFFER. */
  maxBuffer?: number
  /** Independent stderr cap for parsers that stream an arbitrarily large population. */
  maxStderrBuffer?: number
  /** Explicit wall-clock deadline; read commands default to the production backstop. */
  timeoutMs?: number
  /** Overrides only the default read deadline in tests. */
  timeoutMsForTest?: number
  admissionTier?: GitAdmissionTier
  /** See `GitExecOptions.useConfiguredFsmonitor`. */
  useConfiguredFsmonitor?: true
  /** Settle only once the child has exited, also after a cancel or an early stop. */
  terminationBarrier?: boolean
  /** Return true to kill the child and resolve with stoppedEarly=true. */
  onStdout: (chunk: string) => boolean | void
}
