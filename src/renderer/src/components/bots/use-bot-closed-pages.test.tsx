// @vitest-environment happy-dom
import { Children } from 'react'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotItemsList } from './items/BotItemsList'
import { botRefKey } from '@/lib/bot-hosts'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import { BOT_ITEM_NO_FILTER } from '../../../../shared/bots/bot-item-groups'
import type { BotItemsListRead } from '../../../../shared/bots/bot-item-schema'
import { useBotItemReturnRow } from './items/use-bot-item-back-focus'
import { ClosedPageCancelled, ClosedStep, closedOpening } from './items/bot-items-closed-pages'
import { acquireActiveScopedBotItemsRead, KEPT_ITEM_LISTS } from './items/bot-items-kept-cache'
import { useBotItemsShownList } from './items/use-bot-items-shown-list'
import {
  useBotItemWalk,
  useBotItemWalkSession,
  useFilteredBotItemWalk
} from './items/use-bot-item-walk'
import { useBotGroupItems } from './use-bot-group-items'

const reads = vi.hoisted(
  () => new Array<(value: BotItemsListRead | PromiseLike<BotItemsListRead>) => void>()
)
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

function mount(view: string, id = `closed-${++serial}`, initialChat = 'chat-home', seen = 'e1') {
  const bot = makeTestBot({ id })
  const members = [bot]
  const useSingle = (chatId: string) => {
    const session = useBotItemWalkSession(id)
    const filter = session.current?.filters?.filter ?? { ...BOT_ITEM_NO_FILTER, chatIds: [chatId] }
    const list = useBotItemsShownList(bot, null, filter, 10_000, seen)
    return { list, readers: null, walk: useFilteredBotItemWalk(list, session, { filter }) }
  }
  const useGroup = (chatId: string) => {
    const session = useBotItemWalkSession(id)
    const filter = session.current?.filters?.filter ?? {
      ...BOT_ITEM_NO_FILTER,
      botIds: [botRefKey(bot)]
    }
    const groupChatIds = session.current?.filters?.groupChatIds ?? [chatId]
    const { list, readers } = useBotGroupItems(members, filter, 10_000, () => groupChatIds)
    return { list, readers, walk: useFilteredBotItemWalk(list, session, { filter, groupChatIds }) }
  }
  const useView = view === 'bot' ? useSingle : useGroup
  const { result, rerender, unmount } = renderHook((chatId: string) => useView(chatId), {
    initialProps: initialChat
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
  it('restores the opening chat before reading a remounted walk’s next page', async () => {
    const first = mount(view)
    await land(page(1, 50, 100))
    act(() => first.result.current.walk.open('uid-50'))
    first.unmount()
    const { result } = mount(view, first.id, 'other')
    expect(result.current.walk.canStep(1)).toBe(false)
    await land(page(1, 50, 100))
    expect(result.current.list.groups.closed).toHaveLength(50)
    await act(async () => result.current.walk.step(1))
    await land(page(51, 100, 100))
    expect(result.current.walk.uid).toBe('uid-51')
  })

  it.each(['direct', 'published'])('uses opening unseen order for a %s page', async (via) => {
    const first = mount(view)
    await land(page(1, 50, 52))
    act(() => first.result.current.walk.open('uid-50'))
    first.unmount()
    const { result } = mount(view, first.id, 'chat-home', 'e20')
    await land({ ...page(1, 50, 52), seenEventId: 'e20' })
    const tail = page(51, 52, 52)
    tail.items[0].othersLastEventId = 'e1'
    if (via === 'direct') {
      await act(async () => result.current.walk.step(1))
      await land(tail)
    } else {
      const more = result.current.list.loadMoreClosed!()
      await Promise.resolve()
      await land(tail)
      await more
      await act(async () => result.current.walk.step(1))
    }
    expect(result.current.walk.uid).toBe('uid-52')
    act(() => result.current.walk.step(1))
    expect(result.current.walk.uid).toBe('uid-51')
  })

  it('measures progress from the retreat after a refresh drops two loaded pages', async () => {
    const { result, refresh } = mount(view)
    await land(page(1, 50, 200))
    for (const first of [51, 101]) {
      const more = result.current.list.loadMoreClosed!()
      await Promise.resolve()
      await land(page(first, first + 49, 200))
      await more
    }
    act(() => result.current.walk.open('uid-150'))
    refresh()
    await land(page(1, 50, 200))
    await act(async () => {
      result.current.walk.step(1)
      reads.shift()!(Promise.reject(new Error('lost depth')))
    })
    await land(page(51, 100, 200))
    await land(page(101, 150, 200))
    expect(result.current.walk.pending).toBe(true)
    await land(page(151, 200, 200))
    expect(result.current.walk.uid).toBe('uid-151')
  })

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

it('can step past a cached scope after a failed refresh and a partially landed Show more', async () => {
  const first = mount('bot')
  await land(page(1, 50, 53))
  first.unmount()
  const { result } = mount('bot', first.id)
  await act(async () => reads.shift()!(Promise.reject(new Error('refresh failed'))))
  act(() => result.current.walk.open('uid-50'))
  const failed = expect(result.current.list.loadMoreClosed!()).rejects.toThrow()
  await land(page(1, 50, 53))
  await act(async () => {
    reads.shift()!(Promise.reject(new Error('second page failed')))
    await failed
  })
  expect(result.current.walk.canStep(1)).toBe(true)
  await act(async () => result.current.walk.step(1))
  await land(page(51, 53, 53))
  expect(result.current.walk.uid).toBe('uid-51')
})

function pair(id = `pair-${++serial}`) {
  const members = [makeTestBot({ id }), makeTestBot({ id: `${id}-peer` })]
  const { result, unmount, rerender } = renderHook((botIds: string[] | null = null) => {
    const group = useBotGroupItems(members, { ...BOT_ITEM_NO_FILTER, botIds }, 10_000, () => [
      'chat-home'
    ])
    return { group, walk: useBotItemWalk(group.list, id) }
  })
  return {
    id,
    members,
    result,
    unmount,
    rerender,
    readers: Children.toArray(result.current.group.readers)
  }
}

it('pages a formerly complete member when a new closure pushes its last row behind the cursor', async () => {
  const { result, readers, members } = pair()
  render(readers)
  const first = page(50, 98, 50)
  first.items.push(page(100, 100).items[0])
  const peer = page(1, 49, 101)
  peer.items.push(page(99, 99).items[0])
  peer.nextClosedCursor = '901:99'
  await land(first)
  await land(peer)
  act(() => result.current.walk.open('uid-99'))
  await act(async () => result.current.walk.step(1))
  const id = members[0].id
  emitBotsChangedWindowEvent('local', {
    botIds: [id],
    kinds: ['items'],
    itemUids: { [id]: ['uid-0'] }
  })
  await act(async () => reads.pop()!({ ...page(0, 0, 51), nextClosedCursor: undefined }))
  await land({ ...page(101, 150, 151), counts: { done: 101 } })
  expect(result.current.walk.pending).toBe(true)
  await land(page(100, 100, 51))
  expect(result.current.walk.uid).toBe('uid-100')
  expect(reads).toHaveLength(0)
  expect(result.current.walk.place).toEqual({ index: 100, total: 151 })
  for (let n = 101; n <= 150; n++) {
    act(() => result.current.walk.step(1))
    expect(result.current.walk.uid).toBe(`uid-${n}`)
  }
  await act(async () => result.current.walk.step(1))
  await land(page(151, 151, 101))
  expect(result.current.walk.uid).toBe('uid-151')
})

it('keeps a missing member’s cutoff until its current read lands on remount', async () => {
  const first = pair()
  const mounted = render(first.readers)
  await land(page(1, 50, 51))
  await land(page(133, 133, 1))
  act(() => first.result.current.walk.open('uid-50'))
  mounted.unmount()
  first.unmount()

  const { result, readers } = pair(first.id)
  render(readers[1])
  await land(page(133, 133, 1))
  act(() => result.current.walk.step(1))
  expect(result.current.walk.uid).toBe('uid-50')
  expect(result.current.walk.canStep(1)).toBe(false)
  render(readers[0])
  await land(page(1, 50, 51))
  await act(async () => result.current.walk.step(1))
  await land(page(51, 51, 51))
  expect(result.current.walk.uid).toBe('uid-51')
})

it('retries only the blocking member before failing Next', async () => {
  const { result, readers } = pair()
  render(readers)
  await land(page(1, 50))
  await land(page(151, 200, 500))
  act(() => result.current.walk.open('uid-50'))
  await act(async () => result.current.walk.step(1))
  await land(page(51, 50))
  await land(page(51, 50))
  expect(result.current.walk.failed).toBe(true)
  expect(result.current.walk.uid).toBe('uid-50')
  expect(reads).toHaveLength(0)
})

it('cancels an old visible filter even after switching back to the same members', async () => {
  const { result, readers, rerender, id } = pair()
  render(readers)
  await land(page(1, 50))
  await land(page(151, 200, 500))
  const load = result.current.group.list.loadMoreClosed!
  rerender([botRefKey({ hostId: 'local', id })])
  rerender(null)
  await expect(load()).rejects.toBeInstanceOf(ClosedPageCancelled)
})

it('counts and resolves a reassigned UID once, on the member with its newest version', async () => {
  const { result, readers, members } = pair()
  render(readers)
  const newer = page(1, 50, 51)
  newer.items[0].version = 2
  const previous = page(101, 150, 151)
  previous.items[0] = page(1, 1).items[0]
  previous.counts.done = 51
  await land(newer)
  await land(previous)
  expect(result.current.group.list.closedTotal).toBe(101)
  expect(result.current.group.shown).toHaveLength(99)
  expect(result.current.group.ownerOfUid('uid-1')?.bot).toBe(members[0])
  const more = result.current.group.list.loadMoreClosed!()
  await Promise.resolve()
  const reassigned = page(151, 151, 51)
  reassigned.items[0].version = 2
  await land(reassigned)
  await land(page(151, 151, 51))
  expect((await more).items.filter((item) => item.uid === 'uid-151')).toEqual(reassigned.items)
  expect(result.current.group.ownerOfUid('uid-151')?.bot).toBe(members[0])
  expect(result.current.group.list.closedTotal).toBe(100)
})

function tied(number: number, more = true): BotItemsListRead {
  return {
    items: [makeTestBotItem(number, { status: 'done', lastActivityAt: 900 })],
    counts: { done: more ? 3 : 1 },
    seenEventId: 'e1',
    nextClosedCursor: more ? `900:${number}` : undefined
  }
}

it('holds a tied #1 behind unloaded #50 both on screen and in a direct page', async () => {
  const { result, readers } = pair()
  render(readers)
  await land({
    ...tied(51),
    items: Array.from({ length: 50 }, (_, i) => tied(100 - i).items[0]),
    counts: { done: 52 }
  })
  await land(tied(1, false))
  expect(result.current.group.list.groups.closed.at(-1)?.number).toBe(51)
  const more = result.current.group.list.loadMoreClosed!()
  await Promise.resolve()
  await land({ ...tied(50), counts: { done: 52 } })
  expect((await more).items.slice(-2).map((item) => item.number)).toEqual([51, 50])
})

it('blocks only at the highest stalled cursor, including the item number', () => {
  const sources = [51, 1].map((number) => ({
    key: String(number),
    memberKey: String(number),
    read: tied(number),
    seenEventId: '',
    landed: true
  }))
  const step = new ClosedStep(closedOpening(sources, new Set(), 1000), sources)
  step.record('51', tied(51), tied(50))
  step.record('1', tied(1), tied(1))
  step.record('1', tied(1), tied(1))
  expect(step.blocked).toBe(false)
  step.record('51', tied(50), tied(49, false))
  expect(step.blocked).toBe(true)
})

it.each(['success', 'failure'])(
  'cancels a single-bot page %s across a Needs you round trip',
  async (outcome) => {
    const bot = makeTestBot({ id: `single-${++serial}` })
    const { result, rerender } = renderHook(
      (needsYou: boolean) =>
        useBotItemsShownList(
          bot,
          null,
          { ...BOT_ITEM_NO_FILTER, chatIds: ['chat-home'], needsYou },
          1000,
          ''
        ),
      { initialProps: false }
    )
    await land(page(1, 50))
    const load = result.current.loadMoreClosed!
    const cancelled = expect(load()).rejects.toBeInstanceOf(ClosedPageCancelled)
    rerender(true)
    rerender(false)
    await act(async () => {
      reads.shift()!(outcome === 'success' ? page(51, 100) : Promise.reject(new Error('old page')))
      await cancelled
    })
    await expect(load()).rejects.toBeInstanceOf(ClosedPageCancelled)
  }
)

it('waits for an exhausted member to land but ignores its later cursor when paging Next', async () => {
  const { result, readers, members } = pair()
  render(readers)
  await land(page(51, 100, 101))
  await land(page(1, 1, 1))
  act(() => result.current.walk.open('uid-100'))
  emitBotsChangedWindowEvent('local', { botIds: [members[1].id], kinds: ['items'] })
  await land(page(1, 50, 100))
  await act(async () => result.current.walk.step(1))
  await land(page(101, 101, 101))
  expect(result.current.walk.uid).toBe('uid-101')
  expect(result.current.walk.failed).toBe(false)
})

it('keeps same-ID member filters and counts separate across hosts', async () => {
  const local = makeTestBot({ id: `twin-${++serial}` })
  const remote = stampBotHost('runtime:other', local)
  const members = [local, remote]
  const { result } = renderHook(() =>
    useBotGroupItems(members, { botIds: [botRefKey(remote)], needsYou: false }, 1000, () => [
      'chat-home'
    ])
  )
  render(result.current.readers)
  await land({ ...page(1, 1, 1), items: [makeTestBotItem(1)] })
  await land({ ...page(2, 3, 3), items: [makeTestBotItem(2), makeTestBotItem(3)] })
  expect(result.current.shown.map((item) => item.number)).toEqual([2, 3])
  expect(result.current.openCounts.get(botRefKey(local))).toBe(1)
  expect(result.current.openCounts.get(botRefKey(remote))).toBe(2)
})

it('resolves Back against the new thread scope only after its item read lands', async () => {
  const members = [makeTestBot({ id: `return-${++serial}` })]
  const { result, rerender } = renderHook(
    (chat: string) => {
      const group = useBotGroupItems(members, BOT_ITEM_NO_FILTER, 1000, () => [chat])
      const back = useBotItemReturnRow(group.list.groups, group.itemsLanded)
      return { group, back }
    },
    { initialProps: 'chat-home' }
  )
  const readers = render(result.current.group.readers)
  await land(page(1, 8, 8))
  rerender('new-thread')
  readers.rerender(result.current.group.readers)
  act(() => result.current.back.setTarget({ uid: 'uid-8', walk: null }))
  expect(result.current.back.pending).toBe(true)
  await land(page(1, 9, 9, 'new-thread'))
  expect(result.current.back.focusUid).toBe('uid-8')
})

it('orders a refreshed waiting row by its opening seen mark and drops its removed peer', async () => {
  const { result, readers, members } = pair()
  render(readers)
  await land(page(1, 50, 51))
  await land(page(52, 53, 2))
  act(() => result.current.walk.open('uid-50'))
  await act(async () => result.current.walk.step(1))

  emitBotsChangedWindowEvent('local', { botIds: [members[1].id], kinds: ['items'] })
  const changed = page(53, 53, 1)
  changed.items[0].version = 2
  changed.seenEventId = 'e20'
  await act(async () => reads.pop()!(changed))
  const next = page(51, 51, 51)
  next.items[0].othersLastEventId = 'e1'
  await land(next)

  expect(result.current.walk.uid).toBe('uid-53')
  expect(result.current.walk.place).toEqual({ index: 51, total: 52 })
  act(() => result.current.walk.step(1))
  expect(result.current.walk.uid).toBe('uid-51')
  expect(result.current.walk.canStep(1)).toBe(false)
})

it.each(['planned', 'needs_you'] as const)(
  'waits for a scoped read before revealing a %s return row beyond the cap',
  async (status) => {
    const bot = makeTestBot({ id: `back-${++serial}` })
    const filter = { ...BOT_ITEM_NO_FILTER, chatIds: ['chat-home'] }
    const { result } = renderHook(() => {
      const list = useBotItemsShownList(bot, null, filter, 10_000, 'e1')
      return { list, back: useBotItemReturnRow(list.groups, list.chatRead.landed) }
    })
    const panel = () => (
      <BotItemsList
        bot={bot}
        groups={result.current.list.groups}
        focusUid={result.current.back.focusUid}
        closedTotal={result.current.list.closedTotal}
        onMoreClosed={null}
        now={10_000}
        seenEventId="e1"
        staleDays={null}
        onOpen={() => {}}
      />
    )
    act(() => result.current.back.setTarget({ uid: 'uid-8', walk: null }))
    const list = render(panel(), { wrapper: TooltipProvider })
    expect(result.current.back.pending).toBe(true)
    const current = page(1, 9, 9)
    for (const item of current.items) {
      item.status = status
    }
    await land(current)
    list.rerender(panel())
    expect(document.activeElement?.closest('[data-bot-item]')?.getAttribute('data-bot-item')).toBe(
      '8'
    )
  }
)
