// A recovery child killed by `wsl --terminate` must not be respawned into the distro while WSL still
// lists it as stopping: the respawn would boot the distro the user just stopped.
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as DistroCatalog from '../../../wsl/discovery/distro-catalog'
import type { CodexStateDbBackfillPendingRead } from './codex-state-db-off-main'

const fake = vi.hoisted(
  (): { listed: string[]; children: EventEmitter[]; spawn: ReturnType<typeof vi.fn> } => ({
    listed: [],
    children: [],
    spawn: vi.fn()
  })
)

vi.mock('./codex-state-db-backfill-recovery-process', () => ({
  spawnCodexBackfillRecoveryProcess: fake.spawn,
  stopCodexBackfillRecoveryProcess: async () => undefined
}))
// Only wsl.exe is faked: the running-list cache, its anchors and the gate's notes are real.
vi.mock('../../../wsl/discovery/distro-catalog', async (importOriginal) => {
  const { resolveRunningWslDistros } =
    await import('../../../wsl/discovery/wsl-running-distro-cache')
  return {
    ...(await importOriginal<typeof DistroCatalog>()),
    listRunningWslDistrosAsync: (
      options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
    ) => resolveRunningWslDistros(async () => [...fake.listed], options)
  }
})

import { runCodexStateDbBackfillRecovery } from './codex-state-db-backfill-recovery'
import { sleepUntilPerformanceTime } from '../../../wsl/discovery/wsl-distro-stop-window'

const platform = process.platform
const DISTRO = 'CodexHost'
const HOME = `\\\\wsl.localhost\\${DISTRO}\\home\\me\\.codex`
const PENDING: CodexStateDbBackfillPendingRead = {
  status: { kind: 'incomplete', stateDbPath: `${HOME}\\state_5.sqlite`, status: 'running' },
  pending: 'pending'
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  fake.spawn.mockImplementation(() => {
    const child = new EventEmitter()
    fake.children.push(child)
    return { child, supervised: false }
  })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.useRealTimers()
})

it('does not respawn into a distro still listed inside the stop confirm window', async () => {
  fake.listed = [DISTRO]
  const recovery = runCodexStateDbBackfillRecovery(HOME, new AbortController().signal, {
    readBackfill: async () => PENDING,
    readStatus: async () => ({ kind: 'no-answer' }),
    now: () => 0,
    // On the fake clock, so the test steps through the polls.
    sleep: (ms) => sleepUntilPerformanceTime(performance.now() + ms)
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.spawn).toHaveBeenCalledTimes(1)

  // `wsl -t` kills the child late in a progress poll; the poll and the respawn's 2 s retry delay
  // both re-gate while WSL still lists the distro, and the terminate ends 3 s after the kill.
  await vi.advanceTimersByTimeAsync(4_900)
  fake.children[0].emit('exit', 1)
  await vi.advanceTimersByTimeAsync(3_000)
  fake.listed = []
  await vi.advanceTimersByTimeAsync(10_000)

  expect(await recovery).toEqual({ outcome: 'stopped', spawnCount: 1 })
  expect(fake.spawn).toHaveBeenCalledTimes(1)
})
