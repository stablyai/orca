import { expect, it, vi } from 'vitest'
import * as windowsJobs from '../../../windows/windows-job-object'
import { runWindowsAntigravityProbe } from './antigravity-usage-windows'

const exitingProbe = { program: process.execPath, args: ['-e', 'process.exit(0)'] }

const jobApi: windowsJobs.WindowsJobObjectApi = {
  createKillOnCloseJob: () => ({}),
  assignProcessToJob: () => false,
  isProcessInJob: () => false,
  terminateJob: () => true,
  resumeSpawned: () => false,
  terminateSpawned: () => true
}

it('does not retry a quota probe outside its job when Windows refuses assignment', async () => {
  const api = vi.spyOn(windowsJobs, 'windowsJobObjectApi').mockReturnValue({
    ...jobApi,
    spawnSuspendedWithJobList: () => ({ ok: false, step: 'job-list', code: 5 })
  })
  try {
    // A fallback to ordinary spawn would run this command successfully.
    await expect(runWindowsAntigravityProbe(exitingProbe)).rejects.toThrow(/job-list/)
  } finally {
    api.mockRestore()
  }
})

it.each([
  ['no job API', null],
  ['an addon without the nested launcher', jobApi]
])('keeps the ordinary quota probe with %s', async (_name, fakeApi) => {
  const api = vi.spyOn(windowsJobs, 'windowsJobObjectApi').mockReturnValue(fakeApi)
  try {
    await expect(runWindowsAntigravityProbe(exitingProbe)).resolves.toMatchObject({ code: 0 })
  } finally {
    api.mockRestore()
  }
})
