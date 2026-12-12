import { afterEach, describe, expect, it, vi } from 'vitest'

const jobApiMock = vi.fn()

vi.mock('./windows-job-object', () => ({
  windowsJobObjectApi: () => jobApiMock()
}))

import { canHandOverWindowsSource } from '../daemon/launch/daemon-live-handover-rebind'

/** Models Win32 nested-job membership: an already-jobbed PID can only join a fresh, empty job. */
function createWin32NestedJobModel() {
  const jobMembers = new Map<object, Set<number>>()
  const pidJobs = new Map<number, Set<object>>()
  const releasedJobs = new Set<object>()

  const api = {
    createKillOnCloseJob: vi.fn(() => {
      const handle = { id: jobMembers.size + 1 }
      jobMembers.set(handle, new Set())
      return handle
    }),
    assignProcessToJob: vi.fn((job: object, pid: number) => {
      const members = jobMembers.get(job)
      if (!members || releasedJobs.has(job)) {
        return false
      }
      const existingJobs = pidJobs.get(pid)
      // Win32 ERROR_ACCESS_DENIED (5): already-jobbed process cannot join a non-empty disjoint job.
      if (existingJobs && existingJobs.size > 0 && members.size > 0) {
        return false
      }
      members.add(pid)
      if (!existingJobs) {
        pidJobs.set(pid, new Set([job]))
      } else {
        existingJobs.add(job)
      }
      return true
    }),
    releaseJob: vi.fn((job: object) => {
      if (!jobMembers.has(job) || releasedJobs.has(job)) {
        return false
      }
      releasedJobs.add(job)
      return true
    })
  }
  return { api, jobMembers, pidJobs, releasedJobs }
}

describe('Windows releasable host job state machine', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.resetModules()
    jobApiMock.mockReset()
  })

  it('enrolls an already-jobbed adopted host PID into a fresh empty nested job and releases both jobs on retirement', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const model = createWin32NestedJobModel()
    jobApiMock.mockReturnValue(model.api)

    // Simulate Daemon A's job already holding the detached orca-terminal-host.exe PID (9876).
    const daemonAJob = model.api.createKillOnCloseJob()
    expect(model.api.assignProcessToJob(daemonAJob, 9876)).toBe(true)

    const hostJob = await import('./windows-host-job')
    const conptyAssign = vi.fn().mockReturnValue(true)

    // Daemon B puts itself in its own non-empty retainedHostJob.
    expect(hostJob.canReleaseHostProcessKillOnCloseJob()).toBe(true)
    expect(
      hostJob.assignHostProcessToKillOnCloseJobWithNative(() => ({
        assignCurrentProcessToJob: conptyAssign
      }))
    ).toBe(true)
    expect(conptyAssign).not.toHaveBeenCalled()

    // Enrolling already-jobbed PID 9876 MUST use a fresh empty nested job (not Daemon B's non-empty job).
    expect(hostJob.assignProcessToHostKillOnCloseJobWithNative(9876)).toBe(true)
    expect(model.pidJobs.get(9876)?.size).toBe(2)

    // Retiring Daemon B releases BOTH Daemon B's own host job and the adopted host's nested job.
    expect(hostJob.releaseHostProcessKillOnCloseJob()).toBe(true)
    expect(model.releasedJobs.size).toBe(2)
    // Subsequent release is a safe no-op.
    expect(hostJob.releaseHostProcessKillOnCloseJob()).toBe(true)
    expect(model.api.releaseJob).toHaveBeenCalledTimes(2)
  })

  it('marks handover unreleasable when falling back to un-releasable conpty job and cleans up failed job handles', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const leakedHandle = { id: 'failed-job' }
    const releaseJob = vi.fn().mockReturnValue(true)
    jobApiMock.mockReturnValue({
      createKillOnCloseJob: vi.fn().mockReturnValue(leakedHandle),
      assignProcessToJob: vi.fn().mockReturnValue(false),
      releaseJob
    })

    const hostJob = await import('./windows-host-job')
    expect(
      hostJob.assignHostProcessToKillOnCloseJobWithNative(() => ({
        assignCurrentProcessToJob: () => true
      }))
    ).toBe(true)
    expect(releaseJob).toHaveBeenCalledWith(leakedHandle)
    expect(hostJob.canReleaseHostProcessKillOnCloseJob()).toBe(false)
    expect(hostJob.releaseHostProcessKillOnCloseJob()).toBe(false)
  })

  it('requires windowsReleasableHostJob capability on win32 so upgrades from older daemons decline safely', () => {
    const oldDaemon = { getDaemonIdentity: () => ({ pid: 1, startedAtMs: 1, launchNonce: 'a' }) }
    const newDaemon = {
      getDaemonIdentity: () => ({
        pid: 1,
        startedAtMs: 1,
        launchNonce: 'a',
        windowsReleasableHostJob: true as const
      })
    }
    expect(canHandOverWindowsSource(oldDaemon, 'win32')).toBe(false)
    expect(canHandOverWindowsSource(newDaemon, 'win32')).toBe(true)
    expect(canHandOverWindowsSource(oldDaemon, 'darwin')).toBe(true)
    expect(canHandOverWindowsSource(oldDaemon, 'linux')).toBe(true)
  })
})
