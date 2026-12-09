// QA: Move to host about 5 s after starting the distro from a shell said "Couldn't reach"; the
// second click worked. The first read lagged the start.
import { describe, expect, it, vi } from 'vitest'
import {
  readWslMoveNewHostWhenReady,
  WSL_MOVE_NEW_HOST_READY_WAIT_MS
} from './wsl-move-new-host-ready'

function clock() {
  let now = 0
  return { now: () => now, sleep: async (ms: number) => void (now += ms) }
}

describe('Move to host right after the distro started', () => {
  it('waits for a running distro’s host instead of reading it unreachable', async () => {
    const reads = ['stopped', null, { environmentId: 'wsl:ubuntu' }] as const
    const readOnce = vi.fn(async () => reads[readOnce.mock.calls.length - 1])
    const result = await readWslMoveNewHostWhenReady({
      readOnce,
      runningState: async () => 'running',
      ...clock()
    })
    expect(result).toEqual({ environmentId: 'wsl:ubuntu' })
    expect(readOnce).toHaveBeenCalledTimes(3)
  })

  it('answers stopped at once when a fresh read says the distro is not running', async () => {
    const readOnce = vi.fn(async () => 'stopped' as const)
    await expect(
      readWslMoveNewHostWhenReady({ readOnce, runningState: async () => 'stopped', ...clock() })
    ).resolves.toBe('stopped')
    expect(readOnce).toHaveBeenCalledTimes(1)
  })

  it('gives up once the bounded wait is over', async () => {
    const time = clock()
    const result = await readWslMoveNewHostWhenReady({
      readOnce: async () => null,
      runningState: async () => 'running',
      ...time
    })
    expect(result).toBeNull()
    expect(time.now()).toBeGreaterThanOrEqual(WSL_MOVE_NEW_HOST_READY_WAIT_MS)
  })
})
