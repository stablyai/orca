import { windowsProcessTreeAddon } from './windows-process-table'

/** Kill-on-close job exports of the patched windows-process-tree addon. */
export type WindowsJobObjectApi = {
  /** `allowBreakaway`: a member may leave it when it asks (installers, updaters). */
  createKillOnCloseJob: (allowBreakaway?: boolean) => unknown
  assignProcessToJob: (job: unknown, pid: number) => boolean
  /** null when the process could not be opened. */
  isProcessInJob: (job: unknown, pid: number) => boolean | null
  /** Ends every member, then closes the job. */
  terminateJob: (job: unknown) => boolean
  /** Clears kill-on-close, then closes the job, so its members outlive it; false keeps it open. */
  releaseJob?: (job: unknown) => boolean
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
    ...(typeof addon.releaseJob === 'function' ? { releaseJob: addon.releaseJob } : {})
  }
}
