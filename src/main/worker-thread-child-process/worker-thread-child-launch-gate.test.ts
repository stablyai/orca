import { expect, it } from 'vitest'
import { gateQueuedLaunch } from './worker-thread-child-launch-gate'
import { LAUNCH_CLAIMED } from './worker-thread-child-process-protocol'

const flag = (): Int32Array => new Int32Array(new SharedArrayBuffer(4))
const launch = (withdrawWhenSet: Int32Array) => ({ program: 'taskkill', args: [], withdrawWhenSet })
const alwaysRunning = (): boolean => true

// Main withdraws with compareExchange(0 -> 1); only one side can win the queued launch.
it('lets a withdrawal stop a queued launch only until the worker claims it', () => {
  const claimed = flag()
  expect(gateQueuedLaunch(launch(claimed), alwaysRunning)).toBe('start')
  expect(Atomics.compareExchange(claimed, 0, 0, 1)).toBe(LAUNCH_CLAIMED)

  const withdrawn = flag()
  expect(Atomics.compareExchange(withdrawn, 0, 0, 1)).toBe(0)
  expect(gateQueuedLaunch(launch(withdrawn), alwaysRunning)).toBe('withdraw')
})
