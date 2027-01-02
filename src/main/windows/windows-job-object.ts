import { windowsProcessTreeAddon } from './windows-process-table'

export type WindowsSuspendedSpawnResult =
  | { ok: true; pid: number; process: unknown; brokeAway: boolean; assigned: boolean }
  | { ok: false; step: string; code: number }

type WindowsAsyncSuspendedSpawn =
  | { ok: true; start: unknown }
  | { ok: false; step: string; code: number }

/** Kill-on-close job exports of the patched windows-process-tree addon. */
export type WindowsJobObjectApi = {
  /** true adds BREAKAWAY_OK, so a member that asks for breakaway starts outside the job. */
  createKillOnCloseJob: (allowBreakaway?: boolean) => unknown
  assignProcessToJob: (job: unknown, pid: number) => boolean
  /** null when the process could not be opened. */
  isProcessInJob: (job: unknown, pid: number) => boolean | null
  /** Ends every member, then closes the job. */
  terminateJob: (job: unknown) => boolean
  /** Clears kill-on-close, then closes the job, so its members outlive it; false keeps it open. */
  releaseJob?: (job: unknown) => boolean
  /** Starts a child suspended in the job on a worker thread, outside the caller's jobs where they
   *  allow it, with stdio on the named pipes `<pipePrefix>-0..2`; `file` is looked up as libuv does. */
  spawnSuspendedInJob?: (
    job: unknown,
    file: string,
    commandLine: string,
    cwd: string,
    environment: string,
    searchPath: string,
    pipePrefix: string,
    onExit: (code: number, releasedAtMs?: number) => void,
    onResult: (result: WindowsSuspendedSpawnResult) => void
  ) => WindowsAsyncSuspendedSpawn
  /** Keeps the caller's inherited job limits while adding the private job. */
  spawnSuspendedWithJobList?: (
    job: unknown,
    file: string,
    commandLine: string,
    cwd: string,
    environment: string,
    searchPath: string,
    pipePrefix: string,
    onExit: (code: number, releasedAtMs?: number) => void
  ) => WindowsSuspendedSpawnResult
  /** Cancels a pending asynchronous start from `spawnSuspendedInJob`; never waits. */
  cancelSpawn?: (start: unknown) => void
  resumeSpawned?: (process: unknown) => boolean
  /** False once it has exited. */
  terminateSpawned?: (process: unknown) => boolean
  /** Holds one handle from creation-time check through TerminateProcess. */
  terminateProcessByIdentity?: (pid: number, creationTimeMs: number) => boolean
  /** Keeps a handle to this process's parent until exit, so its pid is never reused. */
  holdParentProcess?: (parentPid: number) => boolean
}

/** The job exports, or null off Windows or with an addon built before them. */
export function windowsJobObjectApi(): WindowsJobObjectApi | null {
  const addon = windowsProcessTreeAddon()
  if (
    typeof addon?.createKillOnCloseJob !== 'function' ||
    typeof addon.assignProcessToJob !== 'function' ||
    typeof addon.isProcessInJob !== 'function' ||
    typeof addon.terminateJob !== 'function'
  ) {
    return null
  }
  return {
    createKillOnCloseJob: addon.createKillOnCloseJob,
    assignProcessToJob: addon.assignProcessToJob,
    isProcessInJob: addon.isProcessInJob,
    terminateJob: addon.terminateJob,
    ...(typeof addon.releaseJob === 'function' ? { releaseJob: addon.releaseJob } : {}),
    ...(typeof addon.holdParentProcess === 'function'
      ? { holdParentProcess: addon.holdParentProcess }
      : {}),
    ...(typeof addon.resumeSpawned === 'function' && typeof addon.terminateSpawned === 'function'
      ? {
          spawnSuspendedInJob: addon.spawnSuspendedInJob,
          spawnSuspendedWithJobList: addon.spawnSuspendedWithJobList,
          resumeSpawned: addon.resumeSpawned,
          terminateSpawned: addon.terminateSpawned,
          ...(typeof addon.cancelSpawn === 'function' ? { cancelSpawn: addon.cancelSpawn } : {})
        }
      : {})
  }
}
