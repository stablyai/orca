// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'
import { publishPageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'
import { updateTaskCreateText, useTaskCreateDraft } from '../tasks/item-detail/task-draft-rows'
import {
  flushDurableDraftFields,
  isDurableDraftLoaded,
  loadDurableDraftFields,
  readDurableDraftFields,
  releaseDurableDraftFieldSlot,
  subscribeDurableDraftFields,
  updateDurableDraftField
} from './durable-draft-fields'
import {
  durableDraftRow,
  durableDraftRowKey,
  type DurableDraftRowBackend
} from './durable-draft-rows'

afterEach(() => {
  vi.useRealTimers()
  publishPageDeviceStore(null)
})

function issueDraftStore(initial: string | null = null) {
  let stored = initial
  publishPageDeviceStore({
    available: () => true,
    read: async () => ({ status: 'ok', values: [stored] }),
    write: async (_, ops) => {
      stored = ops[0]?.value ?? null
      return { written: true }
    }
  })
  return () => (stored === null ? null : decodeDeviceStoreValue(stored))
}

it('does not attach an unread Linear description to a new GitHub issue', async () => {
  const saved = issueDraftStore(
    encodeDeviceStoreValue({ title: 'old', body: 'still here', source: 'linear' })
  )
  const key = durableDraftRowKey('cold-host', 'taskCreate', '', '')
  const loading = loadDurableDraftFields(key)
  updateTaskCreateText(key, 'title', 'new', 'github')
  await loading
  await flushDurableDraftFields(key)
  expect(saved()).toEqual({ title: 'new', source: 'github' })
})

it('keeps the tracker with a New issue draft until its last text is cleared', async () => {
  const saved = issueDraftStore()
  const key = durableDraftRowKey('issue-host', 'taskCreate', '', '')
  await loadDurableDraftFields(key)
  updateTaskCreateText(key, 'title', 'Linear only', 'linear')
  await flushDurableDraftFields(key)
  expect(saved()).toEqual({ title: 'Linear only', source: 'linear' })

  updateTaskCreateText(key, 'body', 'New edit', 'linear')
  updateTaskCreateText(key, 'title', '')
  expect(readDurableDraftFields(key)).toEqual({ body: 'New edit', source: 'linear' })
  updateTaskCreateText(key, 'body', '')
  await flushDurableDraftFields(key)
  expect(saved()).toBeNull()
})

it('reports a failed New issue draft read instead of exposing an empty form, and restores on retry or reopen', async () => {
  vi.useFakeTimers()
  let stored: string | null = encodeDeviceStoreValue({
    body: 'Saved description',
    source: 'linear'
  })
  let readable = false
  let readCalls = 0
  publishPageDeviceStore({
    available: () => true,
    read: async () => {
      readCalls += 1
      return readable ? { status: 'ok', values: [stored] } : { status: 'unavailable' }
    },
    write: async (_, ops) => {
      stored = ops[0]?.value ?? null
      return { written: true }
    }
  })

  let latest!: ReturnType<typeof useTaskCreateDraft>
  function Harness({ hostId, open }: { hostId: string; open: boolean }) {
    latest = useTaskCreateDraft(hostId, open)
    return null
  }

  let renderer!: ReturnType<typeof create>
  try {
    await act(async () => {
      renderer = create(createElement(Harness, { hostId: 'failed-read-host', open: true }))
    })
    expect(readCalls).toBe(1)
    expect(latest.createDraftPending).toBe(false)
    expect(latest.createDraftLoadFailed).toBe(true)
    expect(latest.createBody).toBe('')
    expect(decodeDeviceStoreValue(stored!)).toEqual({
      body: 'Saved description',
      source: 'linear'
    })

    // Retrying immediately within the 10s backoff window restores the saved description.
    readable = true
    await act(async () => {
      latest.retryCreateDraftLoad()
    })
    expect(readCalls).toBe(2)
    expect(latest.createDraftPending).toBe(false)
    expect(latest.createDraftLoadFailed).toBe(false)
    expect(latest.createBody).toBe('Saved description')
    expect(latest.createDraftSource).toBe('linear')

    await act(async () => {
      latest.setCreateTitle('New title', 'linear')
    })
    const key = durableDraftRowKey('failed-read-host', 'taskCreate', '', '')
    await flushDurableDraftFields(key)
    expect(decodeDeviceStoreValue(stored!)).toEqual({
      title: 'New title',
      body: 'Saved description',
      source: 'linear'
    })

    // Closing and reopening within the 10s backoff window retries immediately and clears failure even for an empty store.
    stored = null
    readable = false
    readCalls = 0
    await act(async () => {
      renderer.update(createElement(Harness, { hostId: 'reopen-empty-host', open: true }))
    })
    expect(readCalls).toBe(1)
    expect(latest.createDraftLoadFailed).toBe(true)
    await act(async () => {
      renderer.update(createElement(Harness, { hostId: 'reopen-empty-host', open: false }))
    })
    readable = true
    await act(async () => {
      renderer.update(createElement(Harness, { hostId: 'reopen-empty-host', open: true }))
    })
    expect(readCalls).toBe(2)
    expect(latest.createDraftPending).toBe(false)
    expect(latest.createDraftLoadFailed).toBe(false)

    // Without an available device store, the sheet settles without a spurious load error.
    publishPageDeviceStore({
      available: () => false,
      read: async () => ({ status: 'unavailable' }),
      write: async () => ({ written: false, refusal: 'unavailable' })
    })
    await act(async () => {
      renderer.update(createElement(Harness, { hostId: 'unavailable-store-host', open: true }))
    })
    expect(latest.createDraftPending).toBe(false)
    expect(latest.createDraftLoadFailed).toBe(false)

    publishPageDeviceStore(null)
    await act(async () => {
      renderer.update(createElement(Harness, { hostId: 'no-store-host', open: true }))
    })
    expect(latest.createDraftPending).toBe(false)
    expect(latest.createDraftLoadFailed).toBe(false)
  } finally {
    await act(async () => renderer.unmount())
  }
})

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

it('releases an empty field slot after an in-flight clear unless reopened first', async () => {
  let stored: string | null = encodeDeviceStoreValue({ card: 'saved' })
  let readCalls = 0
  const writes: (() => void)[] = []
  const waiters: (() => void)[] = []
  const nextWrite = () =>
    new Promise<void>((resolve) => {
      waiters.push(resolve)
    })
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
  publishPageDeviceStore({
    available: () => true,
    read: async () => {
      readCalls += 1
      return { status: 'ok', values: [stored] }
    },
    write: async (_, ops) => {
      await new Promise<void>((resolve) => {
        writes.push(() => {
          stored = ops[0]?.value ?? null
          resolve()
        })
        waiters.shift()?.()
      })
      return { written: true }
    }
  })

  const releasedKey = durableDraftRowKey('release-host', 'itemAnswerCard', '', 'gone')
  await loadDurableDraftFields(releasedKey)
  const firstClear = nextWrite()
  updateDurableDraftField(releasedKey, 'card', '')
  releaseDurableDraftFieldSlot(releasedKey)
  await firstClear
  expect(isDurableDraftLoaded(releasedKey)).toBe(true)
  expect(writes).toHaveLength(1)
  writes.shift()?.()
  await settle()
  expect(stored).toBeNull()
  expect(isDurableDraftLoaded(releasedKey)).toBe(false)
  const readsBeforeReload = readCalls
  await loadDurableDraftFields(releasedKey)
  expect(readCalls).toBe(readsBeforeReload + 1)

  stored = encodeDeviceStoreValue({ card: 'saved' })
  const reopenedKey = durableDraftRowKey('release-host', 'itemAnswerCard', '', 'reopened')
  await loadDurableDraftFields(reopenedKey)
  const secondClear = nextWrite()
  updateDurableDraftField(reopenedKey, 'card', '')
  releaseDurableDraftFieldSlot(reopenedKey)
  await secondClear
  const unsubscribe = subscribeDurableDraftFields(reopenedKey, () => {})
  writes.shift()?.()
  await settle()
  const readsBeforeCheck = readCalls
  await loadDurableDraftFields(reopenedKey)
  expect(isDurableDraftLoaded(reopenedKey)).toBe(true)
  expect(readCalls).toBe(readsBeforeCheck)
  expect(stored).toBeNull()
  unsubscribe()
  releaseDurableDraftFieldSlot(reopenedKey)
  expect(isDurableDraftLoaded(reopenedKey)).toBe(false)
})
