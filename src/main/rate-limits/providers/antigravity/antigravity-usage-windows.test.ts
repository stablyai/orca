import { ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import * as windowsJobs from '../../../windows/windows-job-object'
import * as suspended from '../../../windows/windows-job-suspended-child'
import {
  ANTIGRAVITY_USAGE_ARGS,
  ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS,
  ANTIGRAVITY_VERSION_ARGS
} from './antigravity-usage-command'
import { runWindowsAntigravityProbe } from './antigravity-usage-windows'

// Node runs ./usage from cwd, so the agy usage argv exits cleanly when launched normally.
const probeDir = mkdtempSync(join(tmpdir(), 'topo-agy-probe-'))
writeFileSync(join(probeDir, 'usage'), 'process.exit(0)')
const exitingProbe = {
  program: process.execPath,
  args: ANTIGRAVITY_USAGE_SUBCOMMAND_ARGS,
  cwd: probeDir
}

afterAll(() => {
  rmSync(probeDir, { recursive: true, force: true })
})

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

it.each([
  ['--version', ANTIGRAVITY_VERSION_ARGS],
  ['legacy -p /usage', ANTIGRAVITY_USAGE_ARGS]
])('runs %s outside the job so a browser sign-in it opens survives', async (_name, args) => {
  vi.spyOn(windowsJobs, 'windowsJobObjectApi').mockReturnValue(nestedJobApi)
  const spawnInJob = vi.spyOn(suspended, 'spawnSuspendedChildInJob')
  await expect(runWindowsAntigravityProbe({ ...exitingProbe, args })).resolves.toMatchObject({
    timedOut: false
  })
  expect(spawnInJob).not.toHaveBeenCalled()
})

it.each([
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
