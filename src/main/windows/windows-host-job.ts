import { windowsJobObjectApi } from './windows-job-object'

type NativeHostJobAssign = {
  assignCurrentProcessToJob?: () => boolean
  assignCurrentProcessToStrictJob?: () => boolean
}

let hostJobAssigned: boolean | null = null
// Pin N-API job externals for process lifetime so GC never closes the handle and kills the host.
let retainedHostJob: unknown = null
let retainedStrictHostJob: unknown = null
// Fresh, empty nested jobs created per adopted detached orca-terminal-host.exe PID (Win32 rejects assigning an already-jobbed PID to a non-empty disjoint job).
let retainedAdoptedHostJobs: unknown[] = []

/** Tree kills find children by parent pid, so a dead parent's reused pid could lead one here. */
export function holdWindowsParentProcess(): void {
  windowsJobObjectApi()?.holdParentProcess?.(process.ppid)
}

function assignHostViaJobObjectAddon(allowBreakaway: boolean): boolean {
  const api = windowsJobObjectApi()
  if (!api) {
    return false
  }
  let job: unknown = null
  let assigned = false
  try {
    job = api.createKillOnCloseJob(allowBreakaway)
    if (!job) {
      return false
    }
    assigned = api.assignProcessToJob(job, process.pid)
    if (!assigned) {
      return false
    }
    if (allowBreakaway) {
      retainedHostJob = job
    } else {
      retainedStrictHostJob = job
    }
    return true
  } catch {
    return false
  } finally {
    if (job && !assigned) {
      try {
        api.releaseJob?.(job)
      } catch {}
    }
  }
}

export function assignHostProcessToKillOnCloseJobWithNative(
  loadNative: () => NativeHostJobAssign | null
): boolean {
  if (hostJobAssigned !== null) {
    return hostJobAssigned
  }
  if (retainedHostJob !== null) {
    hostJobAssigned = true
    return true
  }
  const hasReleasableAddon = typeof windowsJobObjectApi()?.releaseJob === 'function'
  // Prefer the releasable windows-process-tree job so live handover can release KILL_ON_JOB_CLOSE cleanly.
  if (hasReleasableAddon && assignHostViaJobObjectAddon(true)) {
    hostJobAssigned = true
    return true
  }
  const native = loadNative()
  if (native?.assignCurrentProcessToJob) {
    try {
      if (native.assignCurrentProcessToJob()) {
        hostJobAssigned = true
        return true
      }
    } catch {}
  }
  hostJobAssigned = hasReleasableAddon ? false : assignHostViaJobObjectAddon(true)
  return hostJobAssigned
}

export function assignHostProcessToStrictKillOnCloseJobWithNative(
  loadNative: () => NativeHostJobAssign | null
): boolean {
  if (retainedStrictHostJob !== null) {
    return true
  }
  const native = loadNative()
  if (typeof native?.assignCurrentProcessToStrictJob === 'function') {
    try {
      if (native.assignCurrentProcessToStrictJob()) {
        return true
      }
    } catch {}
  }
  return assignHostViaJobObjectAddon(false)
}

/** True on Windows when the daemon's host jobs can be released cleanly on live handover retirement. */
export function canReleaseHostProcessKillOnCloseJob(): boolean {
  if (process.platform !== 'win32') {
    return false
  }
  const api = windowsJobObjectApi()
  if (typeof api?.releaseJob !== 'function') {
    return false
  }
  return retainedHostJob !== null || hostJobAssigned !== true
}

/** Enroll an adopted detached Rust PTY host into a fresh empty nested kill-on-close job (Win8+ nested jobs). */
export function assignProcessToHostKillOnCloseJobWithNative(pid: number): boolean {
  if (process.platform !== 'win32' || !Number.isSafeInteger(pid) || pid <= 0) {
    return false
  }
  const api = windowsJobObjectApi()
  if (!api || typeof api.releaseJob !== 'function') {
    return false
  }
  let job: unknown = null
  let assigned = false
  try {
    job = api.createKillOnCloseJob(true)
    if (!job) {
      return false
    }
    assigned = api.assignProcessToJob(job, pid)
    if (!assigned) {
      return false
    }
    retainedAdoptedHostJobs.push(job)
    return true
  } catch {
    return false
  } finally {
    if (job && !assigned) {
      try {
        api.releaseJob(job)
      } catch {}
    }
  }
}

/** Clear KILL_ON_JOB_CLOSE and close all host and adopted jobs so handed-over terminals survive daemon exit. */
export function releaseHostProcessKillOnCloseJob(): boolean {
  if (process.platform !== 'win32') {
    return true
  }
  const api = windowsJobObjectApi()
  const release = api?.releaseJob
  let allReleased = retainedHostJob !== null || hostJobAssigned !== true
  if (retainedHostJob !== null) {
    if (typeof release !== 'function') {
      allReleased = false
    } else {
      try {
        if (release(retainedHostJob)) {
          retainedHostJob = null
          hostJobAssigned = false
        } else {
          allReleased = false
        }
      } catch {
        allReleased = false
      }
    }
  }
  if (retainedAdoptedHostJobs.length > 0) {
    const remaining: unknown[] = []
    for (const job of retainedAdoptedHostJobs) {
      if (typeof release !== 'function') {
        remaining.push(job)
        allReleased = false
        continue
      }
      try {
        if (!release(job)) {
          remaining.push(job)
          allReleased = false
        }
      } catch {
        remaining.push(job)
        allReleased = false
      }
    }
    retainedAdoptedHostJobs = remaining
  }
  return allReleased
}
