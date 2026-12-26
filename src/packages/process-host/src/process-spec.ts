import type {
  ChildProcess,
  ChildProcessWithoutNullStreams,
  SpawnOptions as NodeSpawnOptions,
  StdioOptions
} from 'node:child_process'

export type ProcessSpec = {
  /** Prefer an absolute Windows path; stripped Electron PATHs may not resolve bare names. */
  program: string
  args?: readonly string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number | null
  /** Limit for a `launch` to start the child, which then gets the full `timeoutMs`. Without it, `timeoutMs` covers both. */
  startTimeoutMs?: number
  /** Written to stdin then closed. Omit to leave stdin empty and closed. */
  input?: string | Uint8Array
  /** Cap on captured stdout/stderr; output past it is discarded. */
  maxOutputBytes?: number
  /** Capture stdout as bytes without decoding; stdout stays empty in this mode. */
  captureStdoutAsBytes?: boolean
  /** Capture stderr as bytes without decoding; stderr stays empty in this mode. */
  captureStderrAsBytes?: boolean
  killOnOutputLimit?: boolean
  /** Aborting still resolves with the process exit result. */
  signal?: AbortSignal
  /** Keep the child in its own POSIX process group for tree termination. */
  detached?: boolean
  /** Preserve a caller-owned Windows command line such as a cmd.exe invocation. */
  windowsVerbatimArguments?: boolean
  stdio?: NodeSpawnOptions['stdio']
  /** Bun and Node require JSON for an IPC channel shared between the two runtimes. */
  serialization?: NodeSpawnOptions['serialization']
  /** 'wait-for-posix-group' also keeps the runner alive until an interrupted group is quiescent. */
  terminationBarrier?: boolean | 'wait-for-posix-group' | ProcessTerminationBarrier
  /** Normal close or verified termination; native POSIX close after stop alone is insufficient. */
  onChildTerminated?: () => void
  /** Fires only when the whole process tree is proven exited; never fires on root-only fallback after a barrier stop. */
  onTreeTerminationVerified?: () => void
  /** Every raw stdout chunk as it arrives, including any past the capture cap. */
  onStdout?: (chunk: Buffer | string) => void
  /** Every raw stderr chunk as it arrives, including any past the capture cap. */
  onStderr?: (chunk: Buffer | string) => void
  /** Starts the child off this thread; null spawns it here. */
  launch?: (spec: ProcessSpec, outputCapture?: 'head' | 'tail') => LaunchedProcess | null
}

/** A child started elsewhere: its pid arrives with 'spawn', and a launch not yet started can be withdrawn. */
export type LaunchedProcess = {
  child: ChildProcess
  withdrawPendingLaunch: () => void
  /** When the launcher owns a POSIX process group on another thread, runProcess delegates stop/close here. */
  ownedGroup?: {
    stop: () => Promise<boolean>
    close: () => void
    onTerminated: (listener: () => void) => void
  }
}

export type PipedProcessSpec = Omit<ProcessSpec, 'stdio'> & {
  stdio?: 'pipe' | ['pipe', 'pipe', 'pipe' | 'overlapped', ...Exclude<StdioOptions, string>]
}

export type PipedProcessSpawner = (spec: PipedProcessSpec) => ChildProcessWithoutNullStreams

export type ProcessTerminationBarrier = {
  observeStderr?: (chunk: Buffer | string) => void
  signal: (child: ChildProcess, signal?: NodeJS.Signals) => Promise<boolean>
  force: (child: ChildProcess) => Promise<boolean>
}

export type ProcessResult = {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stdoutBytes?: Buffer
  stderr: string
  stderrBytes?: Buffer
  timedOut: boolean
  outputTruncated?: boolean
  stdoutTruncated?: boolean
  stderrTruncated?: boolean
}

export const DEFAULT_PROCESS_TIMEOUT_MS = 30_000
export const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024
