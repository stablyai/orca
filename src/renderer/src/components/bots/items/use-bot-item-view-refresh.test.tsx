// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { classifyBotItemShowError, type BotItemShowOutcomeKey } from './bot-item-view-scheduler'
import { shouldReadBotItemOnNotice } from '../../../../../shared/bots/bot-items-notice-parts'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import { rereadBotItemView, useBotItemView } from './use-bot-item-view'

type Page = {
  item?: BotItem
  events: BotItemEvent[]
  earlierCursor?: string | null
  nextCursor?: string | null
}
const showBotItem = vi.hoisted(() =>
  vi.fn<
    (
      bot: { id: string },
      uid: string,
      page: { before?: string; after?: string; newest?: true; eventsOnly?: true }
    ) => Promise<Page>
  >()
)
vi.mock('./use-bot-items', () => ({ showBotItem }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  if ('api' in window) {
    Reflect.deleteProperty(window, 'api')
  }
})

const bot = { id: 'agent', hostId: 'local' } as const

it('stays unrefreshed while a change that arrived during the first read is still being read', async () => {
  const reads: ((page: Page) => void)[] = []
  showBotItem.mockImplementation(() => new Promise((resolve) => reads.push(resolve)))
  const page = (title: string): Page => ({
    item: makeTestBotItem(1, { uid: 'queued-read', title }),
    events: [],
    earlierCursor: null
  })
  const { result } = renderHook(() => useBotItemView(bot, 'queued-read'))
  expect(reads).toHaveLength(1)
  // A new ask lands on the host while the first read is out.
  rereadBotItemView(bot, 'queued-read')
  await act(async () => reads[0]!(page('Before the ask')))
  expect(result.current.item?.title).toBe('Before the ask')
  expect(result.current.refreshed).toBe(false)
  expect(reads).toHaveLength(2)
  await act(async () => reads[1]!(page('After the ask')))
  expect(result.current.item?.title).toBe('After the ask')
  expect(result.current.refreshed).toBe(true)
})

it('stays unrefreshed on a hidden mid-read notice until visibility returns', async () => {
  const uid = 'hidden-queued-read'
  const reads: ((page: Page) => void)[] = []
  showBotItem.mockReset().mockImplementation(() => new Promise((resolve) => reads.push(resolve)))
  const page = (title: string): Page => ({
    item: makeTestBotItem(22, { uid, title }),
    events: [],
    earlierCursor: null
  })
  const { result } = renderHook(() => useBotItemView(bot, uid))
  expect(reads).toHaveLength(1)
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  act(() =>
    emitBotsChangedWindowEvent('local', {
      botIds: [bot.id],
      kinds: ['items'],
      itemUids: { [bot.id]: [uid] }
    })
  )
  await act(async () => reads[0]!(page('Stale while hidden')))
  expect(result.current.item?.title).toBe('Stale while hidden')
  expect(result.current.refreshed).toBe(false)
  expect(reads).toHaveLength(1)
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(reads).toHaveLength(2)
  await act(async () => reads[1]!(page('Fresh after visible')))
  expect(result.current.item?.title).toBe('Fresh after visible')
  expect(result.current.refreshed).toBe(true)
})

async function startEarlierRead(number: number) {
  const item = makeTestBotItem(number, {
    owner: { botId: bot.id, name: null },
    description: 'Description',
    doneMeans: 'Reviewed',
    closeNote: 'Delivered'
  })
  const listed = makeTestBotItem(number, { owner: { botId: 'next', name: 'Next' } })
  const event = (id: string): BotItemEvent => ({
    id,
    kind: 'commented',
    actor: { kind: 'owner' },
    data: {},
    at: 0
  })
  const first = Promise.withResolvers<Page>()
  const earlier = Promise.withResolvers<Page>()
  const refresh = Promise.withResolvers<Page>()
  showBotItem
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(earlier.promise)
    .mockReturnValueOnce(refresh.promise)
  const { result, rerender } = renderHook(
    (row) => useBotItemView({ ...bot, id: row.owner.botId }, row.uid, row),
    { initialProps: makeTestBotItem(number, { owner: item.owner }) }
  )
  await act(async () => first.resolve({ item, events: [event('e2')], earlierCursor: 'e2' }))
  act(() => result.current.loadEarlier())
  return { item, listed, event, earlier, refresh, result, reassign: () => rerender(listed) }
}

it('keeps detail and merges an earlier page that lands during reassignment', async () => {
  const { item, listed, event, earlier, refresh, result, reassign } = await startEarlierRead(2)
  reassign()
  await act(async () => earlier.resolve({ item, events: [event('e1')], earlierCursor: null }))
  expect(result.current.item).toEqual({ ...item, owner: listed.owner })
  expect(result.current.hasEarlier).toBe(false)
  await act(async () =>
    refresh.resolve({ item: listed, events: [event('e3')], earlierCursor: null })
  )
  expect(result.current.item).toEqual(listed)
  expect(result.current.events.map((entry) => entry.id)).toEqual(['e1', 'e2', 'e3'])
})

it.each([
  [3, 'before', true],
  [4, 'before', false],
  [5, 'after', true],
  [6, 'after', false]
] as const)(
  'retries earlier activity for item %i rejected %s reassignment (retry fails: %s)',
  async (number, when, fails) => {
    const { listed, event, earlier, refresh, result, reassign } = await startEarlierRead(number)
    if (fails) {
      showBotItem.mockRejectedValueOnce(new Error('Earlier activity unavailable'))
    }
    showBotItem.mockImplementationOnce(async ({ id }, uid, { before }) => {
      if (id !== 'next' || uid !== listed.uid || before !== 'e2') {
        throw new Error('Wrong owner or cursor')
      }
      return { item: listed, events: [event('e1')], earlierCursor: null }
    })
    if (when === 'after') {
      reassign()
    }
    await act(async () => earlier.reject(new Error('Reassigned')))
    if (when === 'before') {
      expect(result.current.failed).toBe(true)
      reassign()
    }
    await act(async () => refresh.resolve({ item: listed, events: [], earlierCursor: null }))
    if (fails) {
      expect(result.current.failed).toBe(true)
      expect(result.current.hasEarlier).toBe(true)
      await act(async () => result.current.retry())
    }
    expect(result.current.failed).toBe(false)
    expect(result.current.events.map((entry) => entry.id)).toEqual(['e1', 'e2'])
  }
)

describe('shouldReadBotItemOnNotice and useBotItemView scoping, throttling, pagination and telemetry', () => {
  it('filters notices by itemUids, link kinds, and kindBots while falling back conservatively', () => {
    const noLinks = { hasDispatchLinks: false, hasAutomationLinks: false }
    const dispatchOnly = { hasDispatchLinks: true, hasAutomationLinks: false }
    const autoOnly = { hasDispatchLinks: false, hasAutomationLinks: true }

    expect(shouldReadBotItemOnNotice(undefined, 'b1', 'u1', noLinks)).toBe(true)
    expect(shouldReadBotItemOnNotice({ botIds: ['b1'] }, 'b1', 'u1', noLinks)).toBe(true)
    expect(
      shouldReadBotItemOnNotice(
        { botIds: ['b1'], kinds: ['items'], itemUids: { b1: ['u2'] } },
        'b1',
        'u1',
        noLinks
      )
    ).toBe(false)
    expect(
      shouldReadBotItemOnNotice(
        { botIds: ['b1'], kinds: ['items'], itemUids: { b1: ['u1'] } },
        'b1',
        'u1',
        noLinks
      )
    ).toBe(true)
    expect(
      shouldReadBotItemOnNotice({ botIds: ['b1'], kinds: ['items'] }, 'b1', 'u1', noLinks)
    ).toBe(true)
    expect(
      shouldReadBotItemOnNotice(
        { botIds: ['b1'], kinds: ['workers'], namesItems: true },
        'b1',
        'u1',
        noLinks
      )
    ).toBe(false)
    expect(
      shouldReadBotItemOnNotice(
        { botIds: ['b1'], kinds: ['workers'], namesItems: true },
        'b1',
        'u1',
        dispatchOnly
      )
    ).toBe(true)
    expect(
      shouldReadBotItemOnNotice(
        { botIds: ['b1'], kinds: ['workers'], namesItems: true },
        'b1',
        'u1',
        null
      )
    ).toBe(true)
    expect(
      shouldReadBotItemOnNotice({ botIds: ['b1'], kinds: ['automations'] }, 'b1', 'u1', noLinks)
    ).toBe(false)
    expect(
      shouldReadBotItemOnNotice({ botIds: ['b1'], kinds: ['automations'] }, 'b1', 'u1', autoOnly)
    ).toBe(true)
    // kindBots isolates items for b2 from workers for b1.
    expect(
      shouldReadBotItemOnNotice(
        {
          botIds: ['b1', 'b2'],
          kinds: ['items', 'workers'],
          kindBots: { items: ['b2'], workers: ['b1'] },
          itemUids: { b2: ['u1'] }
        },
        'b1',
        'u1',
        noLinks
      )
    ).toBe(false)
  })

  it('keeps worker changes during refresh and retries failed reads on the next notice', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const uid = 'in-flight'
    const item = makeTestBotItem(32, { uid, links: [] })
    const pending = Promise.withResolvers<Page>()
    showBotItem
      .mockReset()
      .mockResolvedValueOnce({ item, events: [] })
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ item: { ...item, title: 'Done' }, events: [] })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ item, events: [] })
    const { result } = renderHook(() => useBotItemView(bot, uid))
    await act(async () => {})
    rereadBotItemView(bot, uid)
    emitBotsChangedWindowEvent('local', { kinds: ['workers'], namesItems: true })
    await act(async () => pending.resolve({ item: { ...item, title: 'Working' }, events: [] }))
    await act(async () => vi.advanceTimersByTimeAsync(500))
    expect(result.current.item?.title).toBe('Done')
    await act(async () => rereadBotItemView(bot, uid))
    expect(result.current.failed).toBe(true)
    emitBotsChangedWindowEvent('local', { kinds: ['items'], itemUids: { agent: ['other'] } })
    await act(async () => vi.advanceTimersByTimeAsync(500))
    expect(result.current.failed).toBe(false)
    emitBotsChangedWindowEvent('local', { kinds: ['items'], itemUids: { agent: ['other'] } })
    await act(async () => vi.advanceTimersByTimeAsync(500))
    expect(showBotItem).toHaveBeenCalledTimes(5)
  })

  it('ignores unrelated notices, coalesces bursts to 500ms, defers while hidden, keeps reread immediate, and uses eventsOnly on loadEarlier & page 2+', async () => {
    vi.useFakeTimers()
    const uid = 'scoped-throttled-item'
    let visits = 0
    const item = makeTestBotItem(20, {
      uid,
      links: [
        {
          get kind() {
            visits++
            return 'url' as const
          },
          ref: 'https://example.org'
        }
      ]
    })
    const ev = (id: string): BotItemEvent => ({
      id,
      kind: 'commented',
      actor: { kind: 'owner' },
      data: {},
      at: 0
    })
    showBotItem.mockReset()
    showBotItem.mockResolvedValueOnce({ item, events: [ev('e2')], earlierCursor: 'e2' })

    const { result } = renderHook(() => useBotItemView(bot, uid))
    await act(async () => {})
    expect(showBotItem).toHaveBeenCalledTimes(1)

    // Unrelated itemUids and workers-only on a non-dispatch item trigger zero reads.
    act(() => {
      visits = 0
      for (let i = 0; i < 1000; i++) {
        emitBotsChangedWindowEvent('local', {
          botIds: [bot.id],
          kinds: ['items'],
          itemUids: { [bot.id]: ['other-uid'] }
        })
      }
      expect(visits).toBe(0)
      emitBotsChangedWindowEvent('local', {
        botIds: [bot.id],
        kinds: ['workers'],
        namesItems: true
      })
    })
    await act(async () => {
      vi.advanceTimersByTime(1_000)
    })
    expect(showBotItem).toHaveBeenCalledTimes(1)

    // Burst of matching notices coalesces into one trailing read after 500ms.
    showBotItem.mockResolvedValueOnce({ item, events: [ev('e3')], nextCursor: 'e3' })
    showBotItem.mockResolvedValueOnce({ events: [ev('e4')] })
    act(() => {
      emitBotsChangedWindowEvent('local', {
        botIds: [bot.id],
        kinds: ['items'],
        itemUids: { [bot.id]: [uid] }
      })
    })
    // Leading edge runs immediately since >500ms passed.
    await act(async () => {})
    expect(showBotItem).toHaveBeenCalledTimes(3)
    expect(showBotItem.mock.calls[1]?.[2]).toEqual({ after: 'e2' })
    expect(showBotItem.mock.calls[2]?.[2]).toEqual({ after: 'e3', eventsOnly: true })
    expect(result.current.events.map((e) => e.id)).toEqual(['e2', 'e3', 'e4'])

    // Two notices within 500ms coalesce into a single trailing read.
    showBotItem.mockResolvedValueOnce({ item, events: [] })
    act(() => {
      emitBotsChangedWindowEvent('local', {
        botIds: [bot.id],
        kinds: ['items'],
        itemUids: { [bot.id]: [uid] }
      })
      emitBotsChangedWindowEvent('local', {
        botIds: [bot.id],
        kinds: ['items'],
        itemUids: { [bot.id]: [uid] }
      })
    })
    expect(showBotItem).toHaveBeenCalledTimes(3)
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    expect(showBotItem).toHaveBeenCalledTimes(4)

    // Hidden tab defers notice reads until visible, while rereadBotItemView runs immediately.
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    act(() => {
      emitBotsChangedWindowEvent('local', {
        botIds: [bot.id],
        kinds: ['items'],
        itemUids: { [bot.id]: [uid] }
      })
    })
    await act(async () => {
      vi.advanceTimersByTime(1_000)
    })
    expect(showBotItem).toHaveBeenCalledTimes(4)

    showBotItem.mockResolvedValueOnce({ item, events: [] })
    act(() => rereadBotItemView(bot, uid))
    await act(async () => {})
    expect(showBotItem).toHaveBeenCalledTimes(5)

    // Another hidden notice flushes once visibility returns.
    act(() => {
      emitBotsChangedWindowEvent('local', {
        botIds: [bot.id],
        kinds: ['items'],
        itemUids: { [bot.id]: [uid] }
      })
    })
    showBotItem.mockResolvedValueOnce({ item, events: [] })
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await act(async () => {})
    expect(showBotItem).toHaveBeenCalledTimes(6)

    // loadEarlier passes eventsOnly: true and accepts a response without `item`.
    showBotItem.mockResolvedValueOnce({ events: [ev('e1')], earlierCursor: null })
    await act(async () => result.current.loadEarlier())
    expect(showBotItem.mock.calls[6]?.[2]).toEqual({
      newest: true,
      before: 'e2',
      eventsOnly: true
    })
    expect(result.current.events.map((e) => e.id)).toEqual(['e1', 'e2', 'e3', 'e4'])
  })

  it('emits remote_outcome_observed counters for showBotItem outcomes and ignores AbortError', async () => {
    const tracked: [string, unknown][] = []
    Reflect.set(window, 'api', {
      telemetryTrack: vi.fn(async (name: string, props: unknown) => {
        tracked.push([name, props])
        return true
      })
    })
    const remote = { ...bot, hostId: 'runtime:test' } as const
    const uid = 'telemetry-item'
    const item = makeTestBotItem(21, { uid, owner: { botId: bot.id, name: null } })
    showBotItem.mockReset()
    showBotItem
      .mockResolvedValueOnce({ item, events: [] })
      .mockResolvedValueOnce({ item, events: [] })
      .mockRejectedValueOnce(
        new RuntimeRpcCallError({
          id: 'req-1',
          ok: false,
          error: { code: 'runtime_timeout', message: 'Timed out' }
        })
      )
      .mockRejectedValueOnce(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const local = renderHook(() => useBotItemView(bot, uid))
    await act(async () => {})
    expect(tracked).toEqual([])
    local.unmount()
    const { result } = renderHook(() => useBotItemView(remote, uid))
    await act(async () => {})
    act(() => rereadBotItemView(remote, uid))
    await act(async () => {})
    act(() => result.current.retry())
    await act(async () => {})

    expect(tracked).toEqual([
      ['remote_outcome_observed', { key: 'bot_item_show_ok' }],
      ['remote_outcome_observed', { key: 'bot_item_show_timeout' }]
    ])

    const cases: [unknown, BotItemShowOutcomeKey | null][] = [
      [{ code: 'reply_too_large' }, 'bot_item_show_reply_too_large'],
      [{ code: 'runtime_manually_disconnected' }, 'bot_item_show_disconnected'],
      [{ code: 'remote_runtime_unavailable' }, 'bot_item_show_unavailable'],
      [{ code: 'items_unavailable' }, 'bot_item_show_unavailable'],
      [{ code: 'remote_runtime_busy' }, 'bot_item_show_busy'],
      [{ code: 'not_found' }, 'bot_item_show_not_found'],
      [{ code: 'forbidden' }, 'bot_item_show_forbidden'],
      [new Error('boom'), 'bot_item_show_rpc_error'],
      [Object.assign(new Error('aborted'), { name: 'AbortError' }), null]
    ]
    for (const [error, expected] of cases) {
      expect(classifyBotItemShowError(error)).toBe(expected)
    }
  })
})
