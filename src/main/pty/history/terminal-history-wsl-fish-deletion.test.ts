// @orca-isolated-worker -- the running-list cache keeps times of the fake clock, which are the next file's future.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type * as DistroCatalog from '../../wsl/discovery/distro-catalog'
import { resolveRunningWslDistros } from '../../wsl/discovery/wsl-running-distro-cache'
import {
  flushPendingWorktreeHistoryDeletions,
  schedulePendingHistoryTreeRemovals,
  scheduleWorktreeHistoryTreeDeletion
} from './terminal-history-deletion'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'

const wsl = vi.hoisted(() => {
  const state: { listed: string[]; fishRuns: number; probe: () => number; fish: () => number } = {
    listed: [],
    fishRuns: 0,
    probe: () => 127,
    fish: () => 0
  }
  return state
})

// Only wsl.exe is faked: the runner, the PATH probe, the running list and the files are real.
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: async (spec: { args?: readonly string[] }) => {
    const probes = (spec.args ?? []).join(' ').includes('__ORCA_WSL_CAPTURE_BEGIN_')
    wsl.fishRuns += probes ? 0 : 1
    vi.advanceTimersByTime(50)
    return {
      code: probes ? wsl.probe() : wsl.fish(),
      signal: null,
      timedOut: false,
      stdout: '',
      stderr: ''
    }
  }
}))
vi.mock('../../wsl/discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) => resolveRunningWslDistros(async () => [...wsl.listed], options)
}))
vi.mock('../../wsl/execution/wsl-executable-path', () => ({
  resolveWslExecutablePathAsync: async () => 'wsl.exe'
}))
vi.mock('../../wsl/execution/wsl-interop-spawn-directory', () => ({
  resolveWslInteropSpawnCwdAsync: async () => undefined
}))

let userData: string

function deleteHistory(distro: string): { root: string; left: () => string[] } {
  const root = join(userData, 'terminal-history-wsl', distro)
  const dir = join(root, '0123456789abcdef')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'bash_history'), 'x')
  writeFileSync(
    join(dir, 'meta.json'),
    JSON.stringify({ worktreeId: 'r::/w', fishSession: 'orca_0123456789abcdef' })
  )
  expect(scheduleWorktreeHistoryTreeDeletion(dir, root)).toBe(true)
  const pending = join(root, '.pending-delete')
  return {
    root,
    left: () => readdirSync(pending).flatMap((name) => readdirSync(join(pending, name)))
  }
}

async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await flushPendingWorktreeHistoryDeletions()
}

beforeAll(() => {
  userData = mkdtempSync(join(tmpdir(), 'orca-fish-deletion-'))
  installFakeAppEnvironment({ getPath: () => userData })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
})
afterAll(() => {
  vi.useRealTimers()
  rmSync(userData, { recursive: true, force: true })
})

it('starts no fish after a stop during the PATH probe, and keeps the record', async () => {
  wsl.listed = ['Probe']
  wsl.probe = () => {
    wsl.listed = []
    return 127
  }
  const { left } = deleteHistory('Probe')
  await pass(0)
  expect(wsl.fishRuns).toBe(0)
  expect(left()).toEqual(['meta.json'])
})

it('keeps the record when a stop ends the deletion and the distro is back at once', async () => {
  wsl.listed = ['Back']
  wsl.probe = () => 127
  wsl.fish = () => 1
  const { left } = deleteHistory('Back')
  await pass(0)
  expect(left()).toEqual(['meta.json'])

  wsl.fish = () => 0
  await pass(30_000)
  expect(left()).toEqual([])
})

it('stops trying in this run when fish never answers', async () => {
  wsl.listed = ['Bare']
  wsl.fish = () => 127
  wsl.fishRuns = 0
  const { root, left } = deleteHistory('Bare')
  await pass(0)
  await pass(30_000)
  await pass(120_000)
  await schedulePendingHistoryTreeRemovals(root)
  await pass(600_000)
  expect(wsl.fishRuns).toBe(3)
  expect(left()).toEqual(['meta.json'])
})
