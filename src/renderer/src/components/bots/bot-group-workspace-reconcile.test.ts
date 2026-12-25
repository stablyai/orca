import { expect, it } from 'vitest'
import {
  distinguish,
  distinctLabel,
  pendingReadStorageKey,
  readPendingDelivery,
  reconcilePendingReadAcrossPages,
  writePendingDelivery
} from './bot-group-workspace-options'

it('distinguishes same-name folders with parent segment hints', () => {
  const west = {
    id: 'one',
    hostId: 'local',
    name: 'same',
    device: 'Mac',
    path: '/fictional/west/same'
  }
  const east = {
    id: 'two',
    hostId: 'local',
    name: 'same',
    device: 'Mac',
    path: '/fictional/east/same'
  }
  const rows = distinguish([west, east])
  const a = distinctLabel(rows[0])
  const b = distinctLabel(rows[1])
  expect(a).not.toBe(b)
  expect(a).toContain('west')
  expect(b).toContain('east')
})

it('persists and clears original sendRead delivery identity across reopen', () => {
  const store = new Map<string, string>()
  const prev = globalThis.localStorage
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k)
    }
  })
  try {
    const key = pendingReadStorageKey('local', 'room-1')
    writePendingDelivery(key, { id: 'msg-1', file: 'a.txt', seat: 'seat-1', revision: 2 })
    expect(readPendingDelivery(key)).toEqual({
      id: 'msg-1',
      file: 'a.txt',
      seat: 'seat-1',
      revision: 2
    })
    writePendingDelivery(key, undefined)
    expect(readPendingDelivery(key)).toBeUndefined()
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prev })
  }
})

it('reconciles pending sendRead across more than 25 pages without truncating', async () => {
  const targetId = 'msg-on-page-27'
  let calls = 0
  const found = await reconcilePendingReadAcrossPages(
    async (beforeSequence) => {
      calls++
      const pageNum = beforeSequence === undefined ? 1 : 31 - Math.floor(beforeSequence / 10)
      const seq = (30 - pageNum) * 10
      if (pageNum === 27) {
        return {
          messages: [{ id: targetId, sequence: seq, workspaceRead: { seat: 's1', file: 'a.txt' } }],
          hasEarlier: true
        }
      }
      return {
        messages: [{ id: `other-${pageNum}`, sequence: seq }],
        hasEarlier: pageNum < 29
      }
    },
    { id: targetId, seat: 's1', file: 'a.txt' }
  )
  expect(found).toBe(true)
  expect(calls).toBe(27)
})
