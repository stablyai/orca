import { afterEach, expect, it, vi } from 'vitest'
import {
  readWindowsProcessCreationTime,
  readWindowsProcessIdentityTableFresh,
  type WindowsProcessIdentityRow
} from '../../../windows/windows-process-table'
import { WorkerThreadChildProcess } from '../../../worker-thread-child-process/worker-thread-child-process'
import { reportWhenAbandonedRootEnds } from './spawned-command-tree-kill'

vi.mock('../../../windows/windows-process-table', () => ({
  isWindowsProcessStartTimeAvailable: vi.fn(() => true),
  readWindowsProcessCreationTime: vi.fn((): number | null => null),
  readWindowsProcessIdentityTableFresh: vi.fn(async (): Promise<WindowsProcessIdentityRow[]> => [])
}))

const BOUND_ROOT_CREATED_MS = 1_700_000_000_000
const REUSED_PID_CREATED_MS = 1_700_000_050_000
const TEN_MINUTES_MS = 600_000

afterEach(() => {
  vi.useRealTimers()
})

/** Abandons a writer whose bound root is this live test process, so ESRCH never ends the wait. */
async function watchAbandonedRootFor(ms: number): Promise<number> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const writer = new WorkerThreadChildProcess(40, () => false)
  writer.receive({ type: 'spawn', id: 40, pid: process.pid, creationTimeMs: BOUND_ROOT_CREATED_MS })
  reportWhenAbandonedRootEnds(writer, Promise.resolve(false), () => {})
  await vi.advanceTimersByTimeAsync(ms)
  return vi.mocked(readWindowsProcessIdentityTableFresh).mock.calls.length
}

// PR #54295 (STA-21009): a root still ours, or one whose identity is unreadable, is checked by opening its one process; no full-table scan.
it.each([
  ['still the bound process', BOUND_ROOT_CREATED_MS],
  ['unreadable', null]
])('scans no process table while the abandoned root is %s', async (_, creationTimeMs) => {
  vi.mocked(readWindowsProcessIdentityTableFresh).mockClear()
  vi.mocked(readWindowsProcessCreationTime).mockReturnValue(creationTimeMs)
  expect(await watchAbandonedRootFor(TEN_MINUTES_MS)).toBe(0)
})

// PR #54295 (STA-21009): once the pid is reused, at most one scan per backed-off check (1 s doubling to 30 s).
it('scans once per backed-off check while an original child keeps the fence', async () => {
  vi.mocked(readWindowsProcessIdentityTableFresh).mockClear()
  vi.mocked(readWindowsProcessCreationTime).mockReturnValue(REUSED_PID_CREATED_MS)
  vi.mocked(readWindowsProcessIdentityTableFresh).mockImplementation(async () => [
    { pid: 9_102, ppid: process.pid, name: 'git.exe', creationTimeMs: BOUND_ROOT_CREATED_MS + 1 }
  ])
  expect(await watchAbandonedRootFor(TEN_MINUTES_MS)).toBe(24)
})
