import { expect, it, vi } from 'vitest'
import * as windowsJobs from '../../../windows/windows-job-object'
import { runWindowsAntigravityProbe } from './antigravity-usage-windows'

it('does not retry a quota probe outside its job when Windows refuses assignment', async () => {
  const api = vi.spyOn(windowsJobs, 'windowsJobObjectApi').mockReturnValue({
    createKillOnCloseJob: () => ({}),
    assignProcessToJob: () => false,
    isProcessInJob: () => false,
    terminateJob: () => true,
    spawnSuspendedWithJobList: () => ({ ok: false, step: 'job-list', code: 5 }),
    resumeSpawned: () => false,
    terminateSpawned: () => true
  })
  try {
    // A fallback to ordinary spawn would run this command successfully.
    await expect(
      runWindowsAntigravityProbe({ program: process.execPath, args: ['-e', 'process.exit(0)'] })
    ).rejects.toThrow(/job-list/)
  } finally {
    api.mockRestore()
  }
})
