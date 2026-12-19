import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createInMemoryAsyncStorage } from '../test-support/in-memory-async-storage'

let storage = createInMemoryAsyncStorage()

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: (key: string) => storage.getItem(key),
    setItem: (key: string, value: string) => storage.setItem(key, value),
    removeItem: (key: string) => storage.removeItem(key)
  }
}))

const KEY = 'orca:feedPreviewLayout:v1'
const active = (heights: number[], count = heights.length) => ({
  count,
  heights,
  width: 390,
  fontScale: 1
})

async function load() {
  vi.resetModules()
  return import('./feed-preview-layout')
}

function deferred() {
  let resolve!: (raw: string | null) => void
  let reject!: (error: Error) => void
  const promise = new Promise<string | null>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('feed preview layout', () => {
  beforeEach(() => {
    storage = createInMemoryAsyncStorage()
  })

  it('decodes each field on its own, dropping only the corrupt ones', async () => {
    const { decodeFeedPreviewLayout } = await load()
    expect(decodeFeedPreviewLayout('{not json')).toEqual({})
    expect(
      decodeFeedPreviewLayout(
        JSON.stringify({
          botsTotal: -1,
          computerCount: 2,
          active: { ...active([82, 60]), count: 1 }
        })
      )
    ).toEqual({ computerCount: 2 })
    expect(
      decodeFeedPreviewLayout(JSON.stringify({ botsTotal: 7, active: active([60, 82, 82], 5) }))
    ).toEqual({ botsTotal: 7, active: active([60, 82, 82], 3) })
  })

  it('keeps a fresh settle over a delayed older read, and fills the rest from it', async () => {
    const layout = await load()
    const read = deferred()
    layout.seedFeedPreviewLayout(read.promise)
    layout.recordFeedPreviewLayout({ active: active([], 0) })
    read.resolve(JSON.stringify({ botsTotal: 4, active: active([60, 82]) }))
    await settle()
    expect(layout.getFeedPreviewLayout()).toEqual({ botsTotal: 4, active: active([], 0) })
    expect(JSON.parse((await storage.getItem(KEY)) ?? 'null')).toEqual({
      botsTotal: 4,
      active: active([], 0)
    })
  })

  it('stores row heights in display order and rewrites only on change', async () => {
    const layout = await load()
    layout.seedFeedPreviewLayout(Promise.resolve(null))
    await settle()
    layout.recordFeedPreviewLayout({ active: active([60, 82]) })
    await settle()
    const setItem = vi.spyOn(storage, 'setItem')
    layout.recordFeedPreviewLayout({ active: active([60, 82]) })
    await settle()
    expect(setItem).not.toHaveBeenCalled()
    layout.recordFeedPreviewLayout({ active: active([82, 60]) })
    await settle()
    expect(layout.decodeFeedPreviewLayout(await storage.getItem(KEY)).active).toEqual(
      active([82, 60])
    )
  })

  it('never clears on a failed read, and an unpair outlasts a late one', async () => {
    await storage.setItem(KEY, JSON.stringify({ computerCount: 1 }))
    const failed = await load()
    const read = deferred()
    failed.seedFeedPreviewLayout(read.promise)
    read.reject(new Error('unavailable'))
    await settle()
    expect(await storage.getItem(KEY)).not.toBeNull()

    const unpaired = await load()
    const late = deferred()
    unpaired.seedFeedPreviewLayout(late.promise)
    unpaired.clearFeedPreviewLayout()
    late.resolve(JSON.stringify({ computerCount: 1, botsTotal: 2 }))
    await settle()
    expect(unpaired.getFeedPreviewLayout()).toEqual({})
    expect(await storage.getItem(KEY)).toBeNull()
  })

  it('removes the stored value on unpair even when the boot read failed', async () => {
    await storage.setItem(KEY, JSON.stringify({ computerCount: 1 }))
    const layout = await load()
    // The boot batch turns a failed read into null.
    layout.seedFeedPreviewLayout(Promise.resolve(null))
    await settle()
    layout.clearFeedPreviewLayout()
    await settle()
    expect(await storage.getItem(KEY)).toBeNull()
  })

  it('writes nothing and notifies nobody as active counts churn above 3', async () => {
    for (const updates of [10, 100]) {
      storage = createInMemoryAsyncStorage()
      const layout = await load()
      layout.seedFeedPreviewLayout(Promise.resolve(null))
      await settle()
      layout.recordFeedPreviewLayout({ active: active([82, 60, 82], 3) })
      await settle()

      const snapshot = layout.getFeedPreviewLayout()
      const setItem = vi.spyOn(storage, 'setItem')
      const listener = vi.fn()
      const unsubscribe = layout.subscribeFeedPreviewLayout(listener)

      for (let i = 0; i < updates; i += 1) {
        layout.recordFeedPreviewLayout({ active: active([82, 60, 82], 4 + i) })
      }
      await settle()
      unsubscribe()

      expect(setItem).toHaveBeenCalledTimes(0)
      expect(listener).toHaveBeenCalledTimes(0)
      expect(layout.getFeedPreviewLayout()).toBe(snapshot)
    }
  })
})
