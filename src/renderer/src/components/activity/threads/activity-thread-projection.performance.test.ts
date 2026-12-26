// Guards the repeated-report re-render: a working agent's repeated report moves only its clocks, yet each one rebuilt and
// re-rendered every row of the Threads and Agents lists.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { subscribeActivityThreads } from './activity-thread-projection'

const PANE = makePaneKey('tab', '11111111-1111-4111-8111-000000000001')
const MINUTE_MS = 60_000

let revision = 0
let wakes = 0
let stop = (): void => {}

function report(toolInput: string, origin: 'hook' | 'osc' = 'hook'): void {
  const now = Date.now()
  useAppStore.getState().setAgentStatus(
    PANE,
    {
      state: 'working',
      prompt: 'task',
      agentType: 'claude',
      toolInput,
      observation: {
        origin,
        authorityId: 'main',
        incarnation: 0,
        revision: ++revision,
        observedAt: now
      }
    },
    'Claude',
    { updatedAt: now, stateStartedAt: 1 },
    { tabId: 'tab', worktreeId: 'wt' }
  )
}

/** List wakes caused by `act`. */
function wakesFrom(act: () => void): number {
  wakes = 0
  act()
  return wakes
}

beforeEach(() => {
  vi.useFakeTimers()
  useAppStore.setState({ tabsByWorktree: { wt: [makeTab({ id: 'tab', worktreeId: 'wt' })] } })
  report('a')
  stop = subscribeActivityThreads('all', () => {
    wakes += 1
  })
})

afterEach(() => {
  stop()
  vi.useRealTimers()
})

it('wakes the lists for new content or a freshness change, never for a repeated report', async () => {
  const repeat = (): void => {
    for (let i = 0; i < 10; i += 1) {
      vi.advanceTimersByTime(100)
      report('a')
    }
  }
  expect(wakesFrom(repeat)).toBe(0)
  expect(wakesFrom(() => report('b'))).toBe(1)
  expect(wakesFrom(() => report('b', 'osc'))).toBe(1)
  expect(wakesFrom(() => report('b'))).toBe(1)

  // Kept fresh by its repeats, the row still expires once they stop, and one more revives it.
  await vi.advanceTimersByTimeAsync(20 * MINUTE_MS)
  expect(wakesFrom(() => report('b'))).toBe(0)
  await vi.advanceTimersByTimeAsync(20 * MINUTE_MS)
  expect(wakes).toBe(0)
  await vi.advanceTimersByTimeAsync(11 * MINUTE_MS)
  expect(wakes).toBe(1)
  expect(wakesFrom(() => report('b'))).toBe(1)
})
