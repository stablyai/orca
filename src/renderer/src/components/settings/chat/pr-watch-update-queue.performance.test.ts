import { describe, expect, it, vi } from 'vitest'
import {
  bumpProviderRuntimeSessionGeneration,
  getProviderRuntimeSessionGeneration,
  resetProviderRuntimeSessionGenerationForTests
} from '@/runtime/hosts/observations/provider-runtime-context'
import { defaultPrWatchSettings } from '../../../../../shared/settings/pr-watch-settings'
import { getPrWatchQueueDraft, queuePrWatchUpdate } from './pr-watch-update-queue'

describe('pr-watch-update-queue', () => {
  it('coalesces 1000 rapid updates to at most 2 persists and drops queued work on generation switch', async () => {
    resetProviderRuntimeSessionGenerationForTests()
    const base = defaultPrWatchSettings()
    let calls = 0
    let lastMode: string | undefined
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const persist = async (next: { prWatch: { mode: string } }): Promise<void> => {
      calls += 1
      lastMode = next.prWatch.mode
      if (calls === 1) {
        await held
      }
    }

    // No-op update matching current state skips persistence completely.
    queuePrWatchUpdate(base, { mode: 'wake' }, persist)
    expect(calls).toBe(0)

    // 1000 alternating updates while first write is held coalesce into 1 in-flight + 1 latest slot.
    for (let i = 0; i < 1000; i += 1) {
      queuePrWatchUpdate(base, { mode: i % 2 === 0 ? 'show' : 'off' }, persist)
    }
    await Promise.resolve()
    expect(calls).toBe(1)
    expect(getPrWatchQueueDraft(getProviderRuntimeSessionGeneration())?.mode).toBe('off')

    release()
    await vi.waitFor(() => {
      expect(getPrWatchQueueDraft(getProviderRuntimeSessionGeneration())).toBeUndefined()
    })
    expect(calls).toBe(2)
    expect(lastMode).toBe('off')

    // Generation switch while first write is held retires the queued update so 0 extra writes run.
    let genCalls = 0
    let releaseGen!: () => void
    const heldGen = new Promise<void>((resolve) => {
      releaseGen = resolve
    })
    const genPersist = async (): Promise<void> => {
      genCalls += 1
      if (genCalls === 1) {
        await heldGen
      }
    }
    const g0 = getProviderRuntimeSessionGeneration()
    for (let i = 0; i < 100; i += 1) {
      queuePrWatchUpdate(base, { mode: i % 2 === 0 ? 'show' : 'off' }, genPersist)
    }
    await Promise.resolve()
    expect(genCalls).toBe(1)
    bumpProviderRuntimeSessionGeneration()
    releaseGen()
    await vi.waitFor(() => {
      expect(getPrWatchQueueDraft(g0)).toBeUndefined()
    })
    expect(genCalls).toBe(1)

    // Synchronous generation switch before microtask runs skips persist completely (0 calls).
    let staleCalls = 0
    const g1 = getProviderRuntimeSessionGeneration()
    queuePrWatchUpdate(base, { mode: 'show' }, () => {
      staleCalls += 1
    })
    bumpProviderRuntimeSessionGeneration()
    await vi.waitFor(() => {
      expect(getPrWatchQueueDraft(g1)).toBeUndefined()
    })
    expect(staleCalls).toBe(0)
  })
})
