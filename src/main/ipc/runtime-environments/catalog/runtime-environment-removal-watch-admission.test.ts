import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const registry = vi.hoisted(() => ({
  reads: [] as ((ids: Set<string> | null) => void)[],
  changed: null as (() => void) | null,
  held: [] as string[]
}))

vi.mock('./runtime-environment-saved-ids', () => ({
  readSavedRuntimeEnvironmentIds: () =>
    new Promise<Set<string> | null>((resolve) => registry.reads.push(resolve))
}))
vi.mock('./runtime-environment-preference', () => ({
  watchRuntimeEnvironmentRegistry: (_path: string, onChanged: () => void) => {
    registry.changed = onChanged
    return () => {}
  }
}))
vi.mock('../connections/runtime-environment-request-connections', () => ({
  closeRemoteRuntimeRequestConnection: vi.fn(),
  listCachedRuntimeEnvironmentIds: () => new Set(registry.held)
}))

import { admitRuntimeEnvironmentDial } from '../connections/runtime-environment-transport-lifecycle'
import { watchRemovedRuntimeEnvironments } from './runtime-environment-removal-watch'

let stop: (() => void) | null = null

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  registry.reads = []
  registry.changed = null
  registry.held = []
})

afterEach(() => {
  stop?.()
  stop = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Answers the oldest outstanding registry read, then lets the watch act on it. */
async function answer(ids: string[] | null): Promise<void> {
  await vi.waitFor(() => expect(registry.reads.length).toBeGreaterThan(0))
  registry.reads.shift()!(ids && new Set(ids))
  await vi.advanceTimersByTimeAsync(0)
}

async function start(
  saved: string[],
  steps: Parameters<typeof watchRemovedRuntimeEnvironments>[1] = {}
): Promise<void> {
  stop = watchRemovedRuntimeEnvironments('/user-data', steps)
  await answer(saved)
}

describe('removed-server watch: inconclusive reads', () => {
  it('reads again after an unreadable registry, with no later write, and retires the removed host', async () => {
    const run = vi.fn()
    registry.held = ['removed']
    await start(['removed'], { steps: [{ name: 'probe', run }] })

    registry.changed!()
    await answer(null)
    expect(run).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1_000)
    await answer([])

    expect(run).toHaveBeenCalledWith(new Set(['removed']))
  })

  it('backs off between inconclusive reads instead of reading every second', async () => {
    registry.held = ['held']
    await start(['held'])
    registry.changed!()
    await answer(null)

    await vi.advanceTimersByTimeAsync(1_000)
    await answer(null)
    await vi.advanceTimersByTimeAsync(1_999)

    expect(registry.reads).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(registry.reads).toHaveLength(1)
  })
})

describe('removed-server watch: retry backoff', () => {
  it('keeps doubling the delay while an async step keeps rejecting', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = vi.fn(async () => {
      throw new Error('lease busy')
    })
    await start(['removed'], { steps: [{ name: 'lease', run }] })
    registry.changed!()
    await answer([])
    expect(run).toHaveBeenCalledTimes(1)

    const runsAt = async (ms: number): Promise<number> => {
      await vi.advanceTimersByTimeAsync(ms)
      if (registry.reads.length > 0) {
        await answer([])
      }
      return run.mock.calls.length
    }

    expect(await runsAt(1_000)).toBe(2)
    expect(await runsAt(1_000)).toBe(2)
    expect(await runsAt(1_000)).toBe(3)
    expect(await runsAt(3_000)).toBe(3)
    expect(await runsAt(1_000)).toBe(4)
  })
})

describe('removed-server watch: dial admission', () => {
  it('admits a first dial of a server the last read proved saved without another read', async () => {
    await start(['saved'])

    await expect(admitRuntimeEnvironmentDial('saved', false)).resolves.toBe(true)
    expect(registry.reads).toHaveLength(0)
  })

  it('makes every redial wait for a fresh read, and refuses a removed server', async () => {
    await start(['gone'])

    const admitted = admitRuntimeEnvironmentDial('gone', true)
    await answer([])

    await expect(admitted).resolves.toBe(false)
  })

  it('makes a first dial wait while a registry write is still unread', async () => {
    await start(['gone'])
    registry.changed!()

    const admitted = admitRuntimeEnvironmentDial('gone', false)
    await answer([])
    await answer([])

    await expect(admitted).resolves.toBe(false)
  })

  it('answers a dial with a read begun after it asked, not one already in flight', async () => {
    await start(['server'])
    registry.changed!()
    await vi.waitFor(() => expect(registry.reads).toHaveLength(1))

    const admitted = admitRuntimeEnvironmentDial('server', true)
    await answer(['server'])
    let settled = false
    void admitted.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)

    await answer([])
    await expect(admitted).resolves.toBe(false)
  })

  it('lets a dial go ahead when the registry cannot prove the removal', async () => {
    await start(['server'])

    const admitted = admitRuntimeEnvironmentDial('server', true)
    await answer(null)

    await expect(admitted).resolves.toBe(true)
  })

  it('admits every dial once the watch is disposed', async () => {
    await start(['server'])
    const waiting = admitRuntimeEnvironmentDial('server', true)

    stop!()
    stop = null

    await expect(waiting).resolves.toBe(true)
    await expect(admitRuntimeEnvironmentDial('other', true)).resolves.toBe(true)
  })
})
