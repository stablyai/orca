// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { BotItemGroups } from '../../../../../shared/bots/bot-item-groups'
import { useBotItemWalk, type BotItemWalkList } from './use-bot-item-walk'
import type { BotItemsClosedPage } from './use-bot-items-shown-list'

const closed = (number: number): BotItem => makeTestBotItem(number, { status: 'done' })

// Closed holds 2 loaded items of the host's 3: stepping past the second reads the next page.
const loaded = [closed(1), closed(2)]
const groups: BotItemGroups = {
  needs_you: [],
  working: [],
  waiting: [],
  planned: [],
  snoozed: [],
  stale: [],
  closed: loaded
}

function pagedList(): {
  list: BotItemWalkList
  land: (page: BotItemsClosedPage) => Promise<void>
} {
  let resolve: ((page: BotItemsClosedPage) => void) | null = null
  const list: BotItemWalkList = {
    groups,
    closedTotal: 3,
    closedEnded: false,
    loadMoreClosed: () =>
      new Promise<BotItemsClosedPage>((done) => {
        resolve = done
      })
  }
  const land = async (page: BotItemsClosedPage): Promise<void> => {
    await act(async () => {
      resolve?.(page)
    })
  }
  return { list, land }
}

let bots = 0
afterEach(cleanup)

describe('useBotItemWalk: a deletion racing a Closed page read', () => {
  it('drops the deleted item from the walk when the page lands with the next item', async () => {
    const { list, land } = pagedList()
    const { result } = renderHook(() => useBotItemWalk(list, `bot-${bots++}`))
    act(() => result.current.open('uid-2'))
    expect(result.current.place).toEqual({ index: 2, total: 3 })

    act(() => result.current.step(1))
    expect(result.current.pending).toBe(true)
    // The open item is deleted while its next page reads.
    act(() => result.current.markGone('uid-2'))
    await land({ items: [closed(3)], more: false })

    // On the next item, with the deleted one out of the walk.
    expect(result.current.uid).toBe('uid-3')
    expect(result.current.pending).toBe(false)
    expect(result.current.place).toEqual({ index: 2, total: 2 })
  })

  it('keeps the item gone when the page lands without a next item', async () => {
    const { list, land } = pagedList()
    const { result } = renderHook(() => useBotItemWalk(list, `bot-${bots++}`))
    act(() => result.current.open('uid-2'))

    act(() => result.current.step(1))
    act(() => result.current.markGone('uid-2'))
    // The host had no more after all: the walk ends at the deleted item.
    await land({ items: [], more: false })
    expect(result.current.uid).toBe('uid-2')
    expect(result.current.place).toEqual({ index: 2, total: 2 })

    // Still gone: stepping away drops it from the walk.
    act(() => result.current.step(-1))
    expect(result.current.uid).toBe('uid-1')
    expect(result.current.place).toEqual({ index: 1, total: 1 })
  })

  it('does not reopen an item the deletion closed', async () => {
    const botKey = `bot-${bots++}`
    const first = renderHook(() => useBotItemWalk(pagedList().list, botKey))
    act(() => first.result.current.open('uid-2'))
    // The panel remounts (a workspace switch): the item reopens from memory.
    first.unmount()
    const { list, land } = pagedList()
    const { result } = renderHook(() => useBotItemWalk(list, botKey))
    expect(result.current.uid).toBe('uid-2')

    act(() => result.current.step(1))
    // Deleted while reopened from memory: it falls back to the list.
    act(() => result.current.markGone('uid-2'))
    expect(result.current.uid).toBeNull()
    await land({ items: [closed(3)], more: false })

    expect(result.current.uid).toBeNull()
    expect(result.current.pending).toBe(false)
  })

  it('still steps over the next page with no deletion', async () => {
    const { list, land } = pagedList()
    const { result } = renderHook(() => useBotItemWalk(list, `bot-${bots++}`))
    act(() => result.current.open('uid-2'))
    act(() => result.current.step(1))
    await land({ items: [closed(3)], more: false })
    expect(result.current.uid).toBe('uid-3')
    expect(result.current.place).toEqual({ index: 3, total: 3 })
  })
})

describe('useBotItemWalk: split-down mode', () => {
  it('opens in split mode, preserves split across steps and remounts, and clears on close', () => {
    const botKey = `bot-${bots++}`
    const { list } = pagedList()
    const first = renderHook(() => useBotItemWalk(list, botKey))
    expect(first.result.current.split).toBe(false)

    act(() => first.result.current.open('uid-1', { split: true }))
    expect(first.result.current.uid).toBe('uid-1')
    expect(first.result.current.split).toBe(true)

    act(() => first.result.current.step(1))
    expect(first.result.current.uid).toBe('uid-2')
    expect(first.result.current.split).toBe(true)

    first.unmount()
    const second = renderHook(() => useBotItemWalk(list, botKey))
    expect(second.result.current.uid).toBe('uid-2')
    expect(second.result.current.split).toBe(true)

    act(() => {
      second.result.current.close()
    })
    expect(second.result.current.uid).toBeNull()
    expect(second.result.current.split).toBe(false)
  })
})
