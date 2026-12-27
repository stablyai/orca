import { execFileCapture } from '../git/command-runner/process-capture/exec-file-capture'

const DEFAULT_JJ_EXEC_TIMEOUT_MS = 15_000
const DEFAULT_JJ_MAX_BUFFER = 10 * 1024 * 1024

// Pager, color and wrapping would otherwise follow the user's jj config.
const JJ_OUTPUT_ARGS = ['--no-pager', '--color=never', '--config', 'ui.log-word-wrap=false']

// `-R` pins jj to the workspace the caller verified. From the working directory alone jj would walk
// up to a parent workspace if this one's `.jj` went away between the check and the command.
function jjArgs(args: string[], workspaceRoot: string): string[] {
  return [...JJ_OUTPUT_ARGS, '-R', workspaceRoot, ...args]
}

export type JjExecOptions = {
  cwd: string
  timeout?: number
  maxBuffer?: number
  signal?: AbortSignal
  /**
   * Called once the jj process has really exited, which can be after a timeout rejected. A custom
   * runner used for Refresh must call it even when launch fails, or that checkout's queue stays held.
   */
  onChildTerminated?: () => void
  /**
   * Runs the command in its own process group, so on macOS and Linux `onChildTerminated` waits for
   * proof the process is gone even if Orca's spawn worker is lost.
   */
  ownedPosixGroup?: boolean
}

export type JjExecFile = (
  args: string[],
  options: JjExecOptions
) => Promise<{ stdout: string; stderr: string }>

/** Runs the host's native `jj` executable. WSL checkouts are not routed here; callers must not pass one. */
export const jjExecFileAsync: JjExecFile = async (args, options) => {
  const { stdout, stderr } = await execFileCapture('jj', jjArgs(args, options.cwd), {
    cwd: options.cwd,
    encoding: 'utf-8',
    timeout: options.timeout ?? DEFAULT_JJ_EXEC_TIMEOUT_MS,
    maxBuffer: options.maxBuffer ?? DEFAULT_JJ_MAX_BUFFER,
    signal: options.signal,
    onChildTerminated: options.onChildTerminated,
    ...(options.ownedPosixGroup ? { ownedPosixGroup: true } : {})
  })
  return { stdout: String(stdout), stderr: String(stderr) }
}

export function isJjOperationId(value: string): boolean {
  return /^[0-9a-f]{128}$/.test(value)
}

/**
 * The repo's current operation, read without snapshotting the working copy: `--at-op @` alone
 * snapshots, and `--ignore-working-copy` alone merges independent operation heads into a new
 * operation. With both, independent heads fail instead (see isJjOperationDivergedError). Resolving
 * `@` can still drop operation heads that are ancestors of another head.
 */
export async function readJjOperationId(exec: JjExecFile, options: JjExecOptions): Promise<string> {
  const { stdout } = await exec(
    [
      '--ignore-working-copy',
      '--at-op',
      '@',
      'op',
      'log',
      '--no-graph',
      '--limit',
      '1',
      '-T',
      'id'
    ],
    options
  )
  // jj's stock operation store names operations by a 512-bit hash; anything else is unverified.
  if (!isJjOperationId(stdout)) {
    throw new Error('unrecognized `jj op log` output')
  }
  return stdout
}

/**
 * Reads the repo as of one operation: no working-copy snapshot, no new operation, no Git import or
 * export. Loading the repo can still rebuild a missing or outdated jj index.
 */
export function jjReadAtOperationAsync(
  exec: JjExecFile,
  operationId: string,
  args: string[],
  options: JjExecOptions
): Promise<{ stdout: string; stderr: string }> {
  return exec(['--ignore-working-copy', '--at-op', operationId, ...args], options)
}

export function isJjOperationDivergedError(stderr: string): boolean {
  return stderr.includes('The "@" expression resolved to more than one operation')
}
