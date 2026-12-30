// @orca-isolated-worker -- the running-list cache keeps times of the fake clock, which are the next file's future.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type * as DistroCatalog from '../../wsl/discovery/distro-catalog'
import { noteWslDistrosRunning } from '../../wsl/discovery/wsl-background-distro-gate'
import { resolveRunningWslDistros } from '../../wsl/discovery/wsl-running-distro-cache'
import {
  flushPendingWorktreeHistoryDeletions,
  MAX_PENDING_HISTORY_TREE_REMOVALS,
  schedulePendingHistoryTreeRemovals,
  scheduleWorktreeHistoryTreeDeletion
} from './terminal-history-deletion'
import { injectWslFishHistoryEnv } from './terminal-history'
import { hashWorktreeId } from './terminal-history-id'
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
    const line = (spec.args ?? []).join(' ')
    const probes = line.includes('__ORCA_WSL_CAPTURE_BEGIN_')
    const nonce = /__ORCA_WSL_CAPTURE_BEGIN_\s+([A-Za-z0-9_]+)__/.exec(line)?.[1]
    wsl.fishRuns += probes ? 0 : 1
    vi.advanceTimersByTime(50)
    const code = probes ? wsl.probe() : wsl.fish()
    return {
      code,
      signal: null,
      timedOut: false,
      stdout:
        probes && code === 0
          ? `__ORCA_WSL_CAPTURE_BEGIN_${nonce}__/usr/bin\0/home/u\0/usr/bin/env__ORCA_WSL_CAPTURE_END_${nonce}__`
          : '',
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

function deleteHistory(
  distro: string,
  hash = '0123456789abcdef'
): { root: string; left: () => string[] } {
  const root = join(userData, 'terminal-history-wsl', distro)
  const dir = join(root, hash)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'bash_history'), 'x')
  writeFileSync(
    join(dir, 'meta.json'),
    JSON.stringify({ worktreeId: 'r::/w', fishSession: `orca_${hash}` })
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
  // After a silent failure the next running check waits out the settle time first.
  let flushed = false
  const flush = flushPendingWorktreeHistoryDeletions().finally(() => (flushed = true))
  while (!flushed) {
    await vi.advanceTimersByTimeAsync(50)
  }
  await flush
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

it('leaves no record when the login PATH has no fish', async () => {
  wsl.listed = ['NoFish']
  wsl.probe = () => 0
  wsl.fish = () => 127
  wsl.fishRuns = 0
  const { left } = deleteHistory('NoFish')
  await pass(0)
  expect(left()).toEqual([])
  expect(wsl.fishRuns).toBe(1)
})

it('cleans up another distro while a full set of fish deletions keeps failing', async () => {
  wsl.listed = ['Failing', 'Other']
  wsl.probe = () => 0
  wsl.fish = () => 1
  for (let i = 0; i < MAX_PENDING_HISTORY_TREE_REMOVALS; i++) {
    deleteHistory('Failing', i.toString(16).padStart(16, '0'))
  }
  await pass(0)
  wsl.fish = () => 0
  const { left } = deleteHistory('Other')
  await pass(0)
  expect(left()).toEqual([])
})

it.each(['retry', 'distro start'])(
  'keeps the history of a workspace recreated at the same path before the %s',
  async (wait) => {
    installFakeAppEnvironment({ getPath: () => userData })
    const distro = `Recreated ${wait}`
    wsl.listed = wait === 'retry' ? [distro] : []
    wsl.probe = () => 0
    wsl.fish = () => 1
    const { root, left } = deleteHistory(distro, hashWorktreeId('r::/w'))
    await pass(0)
    expect(left()).toContain('meta.json')

    expect(injectWslFishHistoryEnv({}, 'r::/w', distro)).toBe(`orca_${hashWorktreeId('r::/w')}`)
    wsl.listed = [distro]
    wsl.fish = () => 0
    wsl.fishRuns = 0
    noteWslDistrosRunning([distro])
    await pass(600_000)
    expect(wsl.fishRuns).toBe(0)
    expect(left()).toEqual([])
    expect(readdirSync(join(root, hashWorktreeId('r::/w')))).toEqual(['meta.json'])
  }
)
