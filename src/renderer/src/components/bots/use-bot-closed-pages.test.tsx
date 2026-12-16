// @vitest-environment happy-dom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import { BOT_ITEM_NO_FILTER } from '../../../../shared/bots/bot-item-groups'
import type { BotItemsListRead } from '../../../../shared/bots/bot-item-schema'
import { ClosedPageCancelled } from './items/bot-items-closed-pages'
import { acquireActiveScopedBotItemsRead, KEPT_ITEM_LISTS } from './items/bot-items-kept-cache'
import { useBotItemsShownList } from './items/use-bot-items-shown-list'
import { useBotItemWalk } from './items/use-bot-item-walk'
import { useBotGroupItems } from './use-bot-group-items'

const reads = vi.hoisted(() => new Array<(value: BotItemsListRead) => void>())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_target: unknown, method: string) =>
    new Promise<BotItemsListRead>((resolve) => {
      if (method === 'bots.items.owner.list') {
        reads.push(resolve)
      }
    })
}))

let serial = 0
afterEach(() => {
  cleanup()
  reads.length = 0
})

function page(first: number, last: number, total = 150, chatId = 'chat-home'): BotItemsListRead {
  return {
    items: Array.from({ length: last - first + 1 }, (_, i) => {
      const n = first + i
      return makeTestBotItem(n, {
        status: 'done',
        lastActivityAt: 1000 - n,
        chat: { id: chatId, kind: 'home', title: 'Home' }
      })
    }),
    counts: { done: total },
    seenEventId: 'e1',
    nextClosedCursor: last < total ? `${1000 - last}:${last}` : undefined
  }
}

async function land(value: BotItemsListRead) {
  await act(async () => reads.shift()!(value))
}

function mount(view: string, id = `closed-${++serial}`) {
  const bot = makeTestBot({ id })
  const members = [bot]
  const useSingle = (chatId: string) => {
    const filter = { ...BOT_ITEM_NO_FILTER, chatIds: [chatId] }
    const list = useBotItemsShownList(bot, null, filter, 10_000, 'e1')
    return { list, readers: null, walk: useBotItemWalk(list, id) }
  }
  const useGroup = (chatId: string) => {
    const { list, readers } = useBotGroupItems(members, BOT_ITEM_NO_FILTER, 10_000, () => [chatId])
    return { list, readers, walk: useBotItemWalk(list, id) }
  }
  const useView = view === 'bot' ? useSingle : useGroup
  const { result, rerender, unmount } = renderHook((chatId: string) => useView(chatId), {
    initialProps: 'chat-home'
  })
  const readers = render(result.current.readers)
  return {
    id,
    result,
    refresh: () => emitBotsChangedWindowEvent('local', { botIds: [id], kinds: ['items'] }),
    switchChat: () => {
      rerender('other')
      expect(result.current.list.loadMoreClosed).toBeNull()
      readers.rerender(result.current.readers)
    },
    unmount: () => {
      unmount()
      readers.unmount()
    }
  }
}

describe.each(['bot', 'group'])('%s Closed walk', (view) => {
  it('retires a delivered page when a batched close commits 99 without displaying 100', async () => {
    const { result, refresh } = mount(view)
    await land(page(1, 50))
    const more = result.current.list.loadMoreClosed!()
    await Promise.resolve()
    refresh()
    await act(async () => {
      reads.shift()!(page(51, 100))
      await more
      reads.shift()!(page(0, 49, 151))
      await Promise.resolve()
      await Promise.resolve()
      reads.shift()!(page(50, 99, 151))
    })
    expect(result.current.list.groups.closed.at(-1)?.number).toBe(99)
    expect(result.current.list.pendingClosed?.()).toEqual([])
    act(() => result.current.walk.open('uid-99'))
    await act(async () => result.current.walk.step(1))
    await land(page(100, 149, 151))
    expect(result.current.walk.uid).toBe('uid-100')
  })

  it('projects a shared result below 49 when the request started at 50', async () => {
    const { result, refresh } = mount(view)
    await land(page(1, 50))
    refresh()
    const more = result.current.list.loadMoreClosed!()
    await land(page(0, 49, 151))
    act(() => result.current.walk.open('uid-49'))
    await act(async () => result.current.walk.step(1))
    await land(page(50, 99, 151))
    await more
    expect(result.current.walk.uid).toBe('uid-50')
    expect(result.current.walk.place).toEqual({ index: 51, total: 151 })
  })

  it.each([true, false])(
    'walks a refreshed tail once with Show more pending = %s',
    async (queued) => {
      const { result, refresh } = mount(view)
      await land(page(1, 50))
      act(() => result.current.walk.open('uid-50'))
      refresh()
      const more = queued ? result.current.list.loadMoreClosed!() : null
      const refreshed = page(2, 51, 149)
      refreshed.items[0] = page(0, 0).items[0]
      await land(refreshed)
      await act(async () => result.current.walk.step(1))
      expect(result.current.walk.uid).toBe('uid-51')
      await act(async () => result.current.walk.step(1))
      await land(page(52, 101, 149))
      await more
      expect(result.current.walk.uid).toBe('uid-52')
      expect(result.current.walk.place).toEqual({ index: 52, total: 150 })
    }
  )

  it('keeps Next pending through a compacted page of known UIDs', async () => {
    const first = mount(view)
    await land(page(1, 50))
    const more = first.result.current.list.loadMoreClosed!()
    await Promise.resolve()
    await land(page(51, 100))
    await more
    act(() => first.result.current.walk.open('uid-100'))
    first.unmount()
    for (let i = 0; i < KEPT_ITEM_LISTS; i++) {
      acquireActiveScopedBotItemsRead(`overflow-${i}`, page(1, 50)).release(null)
    }
    const { result } = mount(view, first.id)
    await land(page(1, 50))
    expect(result.current.list.groups.closed).toHaveLength(50)
    await act(async () => result.current.walk.step(1))
    await land(page(51, 100))
    expect(result.current.walk.pending).toBe(true)
    await land(page(101, 150))
    expect(result.current.walk.uid).toBe('uid-101')
  })

  it('requeues an interrupted page once and leaves a retriable step on a second stall', async () => {
    const { result } = mount(view)
    await land(page(1, 50))
    act(() => result.current.walk.open('uid-50'))
    await act(async () => result.current.walk.step(1))
    await land(page(51, 50))
    expect(result.current.walk.pending).toBe(true)
    await land(page(51, 50))
    expect(result.current.walk.failed).toBe(true)
    await act(async () => result.current.walk.retry())
    await land(page(51, 100))
    expect(result.current.walk.uid).toBe('uid-51')
  })

  it('cancels both in-flight and stale loads without paging a new chat', async () => {
    const { result, switchChat } = mount(view)
    await land(page(1, 50))
    const stale = result.current.list.loadMoreClosed!
    const cancellations: unknown[] = []
    const tryStale = () => {
      void stale().catch((error: unknown) => cancellations.push(error))
    }
    await act(async () => tryStale())
    const old = reads.shift()!
    switchChat()
    await land(page(1, 50, 100, 'other'))
    await act(async () => tryStale())
    expect(cancellations).toEqual([
      expect.any(ClosedPageCancelled),
      expect.any(ClosedPageCancelled)
    ])
    old(page(51, 100))
    const more = result.current.list.loadMoreClosed!()
    await Promise.resolve()
    act(() => result.current.walk.open('uid-50'))
    await land(page(51, 100, 100, 'other'))
    await more
    await act(async () => result.current.walk.step(1))
    expect(result.current.walk.uid).toBe('uid-51')
    expect(result.current.walk.place).toEqual({ index: 51, total: 100 })
  })
})
