import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  hydrateBotSidebarPinnedKeys,
  writeBotSidebarPinnedKeys
} from './bot-sidebar-pinned-keys-write'

type Deferred = { resolve: () => void; reject: (error: Error) => void; promise: Promise<void> }

function deferred(): Deferred {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { resolve, reject, promise }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('bot-sidebar-pinned-keys-write', () => {
  it('keeps local pins while sequential writes are in flight, then resumes authoritative hydration', async () => {
    const first = deferred()
    const second = deferred()
    const pending = [first, second]
    vi.stubGlobal('window', {
      api: {
        ui: {
          set: () => pending.shift()!.promise
        }
      }
    })

    // Unpin A ([B]), then immediately unpin B ([]) before the first echo settles.
    writeBotSidebarPinnedKeys(['local/b'])
    writeBotSidebarPinnedKeys([])

    const local: readonly string[] = []
    // Earlier echo carrying [B] must not restore B while the second write is still in flight.
    expect(hydrateBotSidebarPinnedKeys(['local/b'], local)).toBe(local)

    first.resolve()
    await flushMicrotasks()
    expect(hydrateBotSidebarPinnedKeys(['local/b'], local)).toBe(local)

    second.resolve()
    await flushMicrotasks()
    // Once all writes settle, hydration adopts persisted state again.
    expect(hydrateBotSidebarPinnedKeys(['local/c'], local)).toEqual(['local/c'])
  })

  it('releases the hold when a write throws synchronously or rejects', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('window', {
      api: {
        ui: {
          set: () => {
            throw new Error('bridge offline')
          }
        }
      }
    })

    writeBotSidebarPinnedKeys(['local/a'])
    await flushMicrotasks()

    expect(hydrateBotSidebarPinnedKeys(['local/persisted'], ['local/a'])).toEqual([
      'local/persisted'
    ])
  })
})
