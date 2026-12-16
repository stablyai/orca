import { ChildProcess } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import * as windowsJobs from '../../../windows/windows-job-object'
import * as suspended from '../../../windows/windows-job-suspended-child'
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

const nestedJobApi: windowsJobs.WindowsJobObjectApi = {
  ...jobApi,
  spawnSuspendedWithJobList: () => ({ ok: false, step: 'job-list', code: 5 })
}

afterEach(() => {
  vi.restoreAllMocks()
})

it.each([
  ['creation', () => null, /create.*job/i],
  ['assignment', jobApi.createKillOnCloseJob, /job-list/]
] as const)(
  'never runs a quota probe outside its job when Windows refuses %s',
  async (_step, createKillOnCloseJob, error) => {
    vi.spyOn(windowsJobs, 'windowsJobObjectApi').mockReturnValue({
      ...nestedJobApi,
      createKillOnCloseJob
    })
    // A fallback to ordinary spawn would run this command successfully.
    await expect(runWindowsAntigravityProbe(exitingProbe)).rejects.toThrow(error)
  }
)

it.each([
  ['no job API', null],
  ['an addon without the nested launcher', jobApi]
])('keeps the ordinary quota probe with %s', async (_name, fakeApi) => {
  vi.spyOn(windowsJobs, 'windowsJobObjectApi').mockReturnValue(fakeApi)
  await expect(runWindowsAntigravityProbe(exitingProbe)).resolves.toMatchObject({ code: 0 })
})

it.runIf(process.platform === 'win32').each([
  ['stdout', 'stderr'],
  ['stderr', 'stdout']
] as const)(
  'keeps late %s bytes when %s finishes first after cancellation',
  async (last, first) => {
    class ProbeChild extends ChildProcess {
      override pid = 1234
      override stdin = null
      override stdout = new PassThrough()
      override stderr = new PassThrough()
    }
    const child = new ProbeChild()
    vi.spyOn(suspended, 'spawnSuspendedChildInJob').mockReturnValue({
      child,
      assigned: true,
      handleReleasedAtMs: () => null
    })
    vi.spyOn(windowsJobs, 'windowsJobObjectApi').mockReturnValue(nestedJobApi)
    const controller = new AbortController()
    const pending = runWindowsAntigravityProbe({ ...exitingProbe, signal: controller.signal })
    controller.abort()
    child.emit('exit', 1, null)
    const output = {
      stdout: '{"conversation_id":"charged"}',
      stderr: 'Authentication required. Please visit the URL'
    }
    child[first].end(output[first])
    setImmediate(() => child[last].end(output[last]))
    await expect(pending).resolves.toMatchObject(output)
  }
)
