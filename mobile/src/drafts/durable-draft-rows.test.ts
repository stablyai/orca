// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { durableDraftRow, type DurableDraftRowBackend } from './durable-draft-rows'

afterEach(() => vi.useRealTimers())

it('persists failed draft edits and clears when storage recovers before hide', async () => {
  vi.useFakeTimers()
  let stored: unknown = null
  let available = false
  let current: string | null = null
  const backend: DurableDraftRowBackend = {
    read: async () => ({ ok: true, value: stored }),
    write: async (value) => {
      if (!available) {
        return false
      }
      stored = value
      return true
    }
  }
  const row = durableDraftRow('draft:chat:fixture:retry', {
    backend: () => backend,
    snapshot: () => current,
    restore: () => {}
  })
  const hide = async (): Promise<void> => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    await row.load()
  }

  await row.load()
  current = 'unsent reply'
  row.save('deferred')
  await vi.runOnlyPendingTimersAsync()
  await row.load()
  expect(stored).toBeNull()

  available = true
  await hide()
  expect(stored).toBe('unsent reply')

  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  available = false
  current = null
  row.save('immediate')
  await row.load()
  expect(stored).toBe('unsent reply')

  available = true
  await hide()
  expect(stored).toBeNull()
})

it('never saves over another page’s text it could not read, nor takes its own save for another’s', async () => {
  vi.useFakeTimers()
  let stored: unknown = null
  let reads = true
  let replies = true
  let current: string | null = null
  const row = durableDraftRow('draft:chat:fixture:shared', {
    backend: () => ({
      followOtherPages: () => () => {},
      read: async () => (reads ? { ok: true, value: stored } : { ok: false }),
      write: async (value) => {
        stored = value
        return replies
      }
    }),
    snapshot: () => current,
    restore: () => {},
    adopt: (saved, before) => {
      current = current === before ? String(saved) : current
    }
  })
  await row.load()

  // The save lands, but its reply is lost; then the text is sent.
  replies = false
  current = 'sent later'
  row.save('immediate')
  await vi.advanceTimersByTimeAsync(0)
  expect(stored).toBe('sent later')
  replies = true
  current = null
  row.save('immediate')
  await vi.advanceTimersByTimeAsync(0)
  expect(current).toBeNull()
  expect(stored).toBeNull()

  stored = 'typed on the other page'
  reads = false
  row.save('immediate')
  await vi.advanceTimersByTimeAsync(0)
  expect(stored).toBe('typed on the other page')
  reads = true
  await vi.advanceTimersByTimeAsync(10_000)
  expect(current).toBe('typed on the other page')
})
