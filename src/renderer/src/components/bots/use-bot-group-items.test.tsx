// @vitest-environment happy-dom
import { StrictMode, useEffectEvent, useLayoutEffect } from 'react'
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { botRefKey } from '@/lib/bot-hosts'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import type { Bot } from '../../../../shared/bot-types'
import type { BotActivityRead } from '../../../../shared/bots/bot-activity-schema'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import type { BotItemFilter } from '../../../../shared/bots/bot-item-groups'
import type { BotItemsListRead } from '../../../../shared/bots/bot-item-schema'
import { BOT_ITEM_LIMITS } from '../../../../shared/bots/bot-items'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import { BotItemOwnerChanged, botItemsByBot, setBotItemsStatus } from './items/bot-item-bulk-writes'
import { useBotItemWalk } from './items/use-bot-item-walk'
import { useBotItems } from './items/use-bot-items'
import { useBotItemsShownList } from './items/use-bot-items-shown-list'
import { useBotGroupItems, type BotGroupItems } from './use-bot-group-items'

const LARGE_BOT_COUNT = 18

const largeBots: readonly Bot[] = Array.from({ length: LARGE_BOT_COUNT }, (_, i) => ({
  id: `group-bot-${i}`,
  name: `Bot ${i}`,
  hostId: 'local',
  folder: `bot-${i}`,
  folderWorkspaceId: `w-group-${i}`,
  agent: 'codex',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: null,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
}))

const rpcResolvers = vi.hoisted(() => ({
  activity: new Map<string, ((value: { activity: BotActivityRead }) => void)[]>(),
  items: new Map<string, ((value: BotItemsListRead) => void)[]>(),
  chatTree: new Map<
    string,
    ((value: { chats: BotChatTreeChat[]; workspaceChats: Record<string, string> }) => void)[]
  >(),
  failNextChatTree: new Set<string>(),
  statusCalls: new Array<{ target: unknown; params: unknown }>()
}))

function enqueueResolver<T>(map: Map<string, ((value: T) => void)[]>, botId: string): Promise<T> {
  return new Promise<T>((resolve) => {
    const queue = map.get(botId) ?? []
    queue.push(resolve)
    map.set(botId, queue)
  })
}

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn((target: unknown, method: string, params?: { botId?: string }) => {
    const botId = params?.botId
    const key =
      botId &&
      typeof target === 'object' &&
      target !== null &&
      'kind' in target &&
      target.kind === 'environment' &&
      'environmentId' in target &&
      typeof target.environmentId === 'string'
        ? `runtime:${target.environmentId}:${botId}`
        : botId
    if (method === 'bots.items.owner.status') {
      rpcResolvers.statusCalls.push({ target, params })
      return Promise.resolve({ ok: true })
    }
    if (method === 'bots.activity' && key) {
      return enqueueResolver(rpcResolvers.activity, key)
    }
    if (method === 'bots.items.owner.list' && key) {
      return enqueueResolver(rpcResolvers.items, key)
    }
    if (method === 'bots.chatTree' && key) {
      if (rpcResolvers.failNextChatTree.delete(key)) {
        return Promise.reject(new Error('chatTree unavailable'))
      }
      return enqueueResolver(rpcResolvers.chatTree, key)
    }
    if (method === 'bots.chats.own') {
      return Promise.resolve({ chats: {}, othersWork: {} })
    }
    if (method === 'bots.tools.list') {
      return Promise.resolve({ own: [] })
    }
    if (method === 'bots.composio.status') {
      return Promise.resolve({ key: 'none', added: false })
    }
    if (method === 'bots.list') {
      return Promise.resolve({ bots: largeBots })
    }
    if (
      method === 'bots.linear.state' ||
      method === 'bots.github.state' ||
      method === 'bots.discord.state' ||
      method === 'bots.telegram.state' ||
      method === 'bots.lark.state'
    ) {
      return Promise.resolve({ ok: false, error: 'off' })
    }
    if (method === 'bots.access.list') {
      return Promise.resolve({ ok: true, value: [] })
    }
    if (method === 'pairedServerAsks.list') {
      return Promise.resolve({ cards: [] })
    }
    return Promise.resolve({})
  })
}))

const FILTER: BotItemFilter = { chatIds: null, botIds: null, needsYou: false }

function GroupItemsHarness({
  members,
  filter = FILTER,
  now = 10_000,
  chatIdsOf,
  onResult
}: {
  members: readonly Bot[]
  filter?: BotItemFilter
  now?: number
  chatIdsOf?: (bot: Bot) => readonly string[] | null
  onResult: (value: BotGroupItems) => void
}): React.JSX.Element {
  const result = useBotGroupItems(members, filter, now, chatIdsOf)
  const publishResult = useEffectEvent(onResult)
  useLayoutEffect(() => {
    publishResult(result)
  }, [result])
  return <>{result.readers}</>
}

function makeActivity(round: number, botId: string): { activity: BotActivityRead } {
  return {
    activity: {
      workers: [],
      inProgress: [],
      completed: [],
      automations: [
        {
          key: `auto-${botId}`,
          automation: {
            id: `auto-${botId}`,
            name: `Auto ${round}`,
            enabled: true,
            dtstart: 1_000,
            rrule: 'FREQ=DAILY',
            updatedAt: round,
            nextRunAt: 10_000 + round * 1_000,
            workspaceId: null
          },
          failing: false
        }
      ],
      waits: []
    }
  }
}

afterEach(() => {
  cleanup()
  rpcResolvers.activity.clear()
  rpcResolvers.items.clear()
  rpcResolvers.chatTree.clear()
  rpcResolvers.failNextChatTree.clear()
  rpcResolvers.statusCalls.length = 0
  vi.restoreAllMocks()
})

it('does not throw React #185 when 18 member readers receive 55+ staggered SyncLane updates', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  let latest: BotGroupItems | null = null
  const readLatest = (): BotGroupItems | null => latest
  const view = render(
    <GroupItemsHarness
      members={largeBots}
      onResult={(value) => {
        latest = value
      }}
    />
  )

  await waitFor(() => {
    expect(rpcResolvers.activity.size).toBe(LARGE_BOT_COUNT)
    expect(rpcResolvers.items.size).toBe(LARGE_BOT_COUNT)
    expect(rpcResolvers.chatTree.size).toBe(LARGE_BOT_COUNT)
  })

  // Deliver 4 rounds x 18 bots = 72 staggered SyncLane updates across microtasks
  // (plus initial items + chatTree reads = 108 store notifications) before DefaultLane's macrotask fires.
  let chain: Promise<void> = Promise.resolve()

  for (const bot of largeBots) {
    chain = chain.then(() => {
      rpcResolvers.items.get(bot.id)?.shift()?.({
        items: [],
        counts: {},
        seenEventId: 'e1'
      })
    })
  }

  for (const bot of largeBots) {
    chain = chain.then(() => {
      rpcResolvers.chatTree.get(bot.id)?.shift()?.({
        chats: [],
        workspaceChats: {}
      })
    })
  }

  for (let round = 1; round <= 4; round++) {
    for (const bot of largeBots) {
      chain = chain.then(async () => {
        const resolve = rpcResolvers.activity.get(bot.id)?.shift()
        resolve?.(makeActivity(round, bot.id))
        // Allow callBotRpcWithAuthority -> readDefault.then -> finally (entry.inFlight = false) before requesting the next round.
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
        if (round < 4) {
          emitBotsChangedWindowEvent('local', { botIds: [bot.id], kinds: ['automations'] })
          // Allow queueMicrotask(start) to enqueue the next callRuntimeRpc before the next round resolves it.
          await Promise.resolve()
        }
      })
    }
  }

  await chain

  await waitFor(() => {
    const current = readLatest()
    expect(current?.ready).toBe(true)
    expect(current?.reads.length).toBe(LARGE_BOT_COUNT)
    for (const read of current?.reads ?? []) {
      expect(read.nextAt).toBe(14_000)
    }
  })

  expect(consoleError).not.toHaveBeenCalled()
  view.unmount()
})

it('settles under StrictMode, deletes removed members from state, and bails out on identical rerenders', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  const strictBots: readonly Bot[] = [0, 1].map((i) => ({
    ...largeBots[i],
    id: `strict-bot-${i}`,
    folder: `strict-${i}`,
    folderWorkspaceId: `w-strict-${i}`
  }))
  let latest: BotGroupItems | null = null
  const readLatest = (): BotGroupItems | null => latest
  const view = render(
    <StrictMode>
      <GroupItemsHarness
        members={strictBots}
        onResult={(value) => {
          latest = value
        }}
      />
    </StrictMode>
  )

  await waitFor(() => {
    for (const bot of strictBots) {
      expect(rpcResolvers.activity.get(bot.id)?.length ?? 0).toBeGreaterThanOrEqual(1)
      expect(rpcResolvers.items.get(bot.id)?.length ?? 0).toBeGreaterThanOrEqual(1)
      expect(rpcResolvers.chatTree.get(bot.id)?.length ?? 0).toBeGreaterThanOrEqual(1)
    }
  })

  for (const bot of strictBots) {
    for (const resolve of rpcResolvers.items.get(bot.id)?.splice(0) ?? []) {
      resolve({ items: [], counts: {}, seenEventId: 'e1' })
    }
    for (const resolve of rpcResolvers.chatTree.get(bot.id)?.splice(0) ?? []) {
      resolve({ chats: [], workspaceChats: {} })
    }
    for (const resolve of rpcResolvers.activity.get(bot.id)?.splice(0) ?? []) {
      resolve(makeActivity(1, bot.id))
    }
  }

  await waitFor(() => {
    const current = readLatest()
    expect(current?.ready).toBe(true)
    expect(current?.reads.map((read) => read.bot.id)).toEqual(['strict-bot-0', 'strict-bot-1'])
  })

  // Identical filter object rerender must not replace settled MemberRead identities.
  const settledReads = readLatest()!.reads
  view.rerender(
    <StrictMode>
      <GroupItemsHarness
        members={strictBots}
        filter={{ chatIds: null, botIds: null, needsYou: false }}
        onResult={(value) => {
          latest = value
        }}
      />
    </StrictMode>
  )
  await act(async () => {
    await Promise.resolve()
  })
  expect(readLatest()?.reads[0]).toBe(settledReads[0])
  expect(readLatest()?.reads[1]).toBe(settledReads[1])

  // Remove strict-bot-1 and flush the microtask + transition cleanup.
  view.rerender(
    <StrictMode>
      <GroupItemsHarness
        members={[strictBots[0]]}
        onResult={(value) => {
          latest = value
        }}
      />
    </StrictMode>
  )
  await act(async () => {
    await Promise.resolve()
  })
  expect(readLatest()?.reads.map((read) => read.bot.id)).toEqual(['strict-bot-0'])

  view.unmount()
  expect(consoleError).not.toHaveBeenCalled()
})

it('routes Done and Cancel for a local item to the local host when a paired member shares the same bot id', async () => {
  const localBot: Bot = { ...largeBots[0], id: 'shared-bot', name: 'Kestrel', hostId: 'local' }
  const pairedBot: Bot = stampBotHost('runtime:env-1', {
    ...largeBots[0],
    id: 'shared-bot',
    name: 'Kestrel (Studio)'
  })
  const localItem = makeTestBotItem(1, {
    uid: 'item-local',
    owner: { botId: 'shared-bot', name: 'Kestrel' },
    title: 'Local work'
  })
  const pairedItem = makeTestBotItem(2, {
    uid: 'item-paired',
    owner: { botId: 'shared-bot', name: 'Kestrel (Studio)' },
    title: 'Paired work'
  })
  let latest: BotGroupItems | null = null
  const readLatest = (): BotGroupItems | null => latest
  render(
    <GroupItemsHarness
      members={[localBot, pairedBot]}
      onResult={(value) => {
        latest = value
      }}
    />
  )

  await waitFor(() => {
    expect(rpcResolvers.items.get('shared-bot')?.length ?? 0).toBeGreaterThanOrEqual(1)
    expect(rpcResolvers.items.get('runtime:env-1:shared-bot')?.length ?? 0).toBeGreaterThanOrEqual(
      1
    )
  })

  const firstClosedPage = Array.from({ length: BOT_ITEM_LIMITS.listPage }, (_, i) =>
    makeTestBotItem(100 + i, {
      uid: `item-local-closed-${i}`,
      status: 'done',
      owner: { botId: 'shared-bot', name: 'Kestrel' },
      lastActivityAt: 1000 - i
    })
  )
  for (const resolve of rpcResolvers.items.get('shared-bot')?.splice(0) ?? []) {
    resolve({
      items: [localItem, ...firstClosedPage],
      counts: { working: 1, done: BOT_ITEM_LIMITS.listPage + 1 },
      seenEventId: 'e1',
      nextClosedCursor: '500:1'
    })
  }
  for (const resolve of rpcResolvers.items.get('runtime:env-1:shared-bot')?.splice(0) ?? []) {
    resolve({ items: [pairedItem], counts: { working: 1 }, seenEventId: 'e1' })
  }
  for (const key of ['shared-bot', 'runtime:env-1:shared-bot']) {
    for (const resolve of rpcResolvers.chatTree.get(key)?.splice(0) ?? []) {
      resolve({ chats: [], workspaceChats: {} })
    }
    for (const resolve of rpcResolvers.activity.get(key)?.splice(0) ?? []) {
      resolve(makeActivity(1, key))
    }
  }

  await waitFor(() => {
    expect(readLatest()?.ready).toBe(true)
  })

  const current = readLatest()!
  expect(current.botOf(localItem)?.hostId).toBe('local')
  expect(current.botOf(pairedItem)?.hostId).toBe('runtime:env-1')

  for (const status of ['done', 'canceled'] as const) {
    for (const [ref, mine] of botItemsByBot([localItem], current.botOf)) {
      await setBotItemsStatus(
        ref,
        mine.map((item) => item.uid),
        status
      )
    }
  }

  expect(rpcResolvers.statusCalls).toEqual([
    expect.objectContaining({
      target: { kind: 'local' },
      params: expect.objectContaining({
        botId: 'shared-bot',
        items: ['item-local'],
        status: 'done'
      })
    }),
    expect.objectContaining({
      target: { kind: 'local' },
      params: expect.objectContaining({
        botId: 'shared-bot',
        items: ['item-local'],
        status: 'canceled'
      })
    })
  ])

  // N2(a): a newly paged Closed item resolves to its read's host, not the later paired twin.
  const localPagedClosed = makeTestBotItem(3, {
    uid: 'item-local-closed',
    status: 'done',
    owner: { botId: 'shared-bot', name: 'Kestrel' },
    title: 'Closed local work',
    lastActivityAt: 400
  })
  const pagePromise = current.list.loadMoreClosed!()
  await waitFor(() => {
    expect(rpcResolvers.items.get('shared-bot')?.length ?? 0).toBeGreaterThanOrEqual(1)
  })
  for (const resolve of rpcResolvers.items.get('shared-bot')?.splice(0) ?? []) {
    resolve({ items: [localPagedClosed], counts: { working: 1, done: 1 }, seenEventId: 'e1' })
  }
  await pagePromise
  expect(current.ownerOfUid('item-local-closed')?.bot.hostId).toBe('local')
})

function closedRow(botId: string, number: number, lastActivityAt = 1000 - number) {
  return makeTestBotItem(number, { owner: { botId, name: botId }, status: 'done', lastActivityAt })
}

function closedRows(id: string, first: number, count = 50) {
  return Array.from({ length: count }, (_, i) => closedRow(id, first + i))
}

function landClosed(
  id: string,
  items: BotItemsListRead['items'],
  done = items.length,
  nextClosedCursor?: string
): void {
  rpcResolvers.items.get(id)!.shift()!({
    items,
    counts: { done },
    seenEventId: 'e1',
    nextClosedCursor
  })
}

async function startClosedPage(total: number) {
  const id = `walk-${total}`
  const peer = `peer-${total}`
  const members = [id, peer].map((key) => ({ ...largeBots[0], id: key }))
  const chats = () => ['chat-home']
  const { result } = renderHook(() => {
    const group = useBotGroupItems(members, FILTER, 10_000, chats)
    return { group, walk: useBotItemWalk(group.list, id) }
  })
  render(result.current.group.readers)
  await waitFor(() => expect(rpcResolvers.chatTree.has(peer)).toBe(true))
  await act(async () => {
    for (const key of [id, peer]) {
      rpcResolvers.chatTree.get(key)!.shift()!({ chats: [], workspaceChats: {} })
    }
    landClosed(peer, [])
    landClosed(id, closedRows(id, 1), total, '950:50')
  })
  const more = result.current.group.list.loadMoreClosed!()
  await Promise.resolve()
  const finish = async () => {
    landClosed(id, closedRows(id, 51), total, total > 100 ? '900:100' : undefined)
    await more
  }
  return { result, finish, id, peer }
}

it('keeps a settled Closed page when opening before the group publishes it', async () => {
  const { result, finish, peer } = await startClosedPage(100)
  await act(async () => {
    await finish()
    expect(result.current.group.list.groups.closed).toHaveLength(50)
    result.current.walk.open('uid-50')
  })
  await act(async () => {
    emitBotsChangedWindowEvent('local', { botIds: [peer], kinds: ['items'] })
    landClosed(peer, [closedRow(peer, 999, 2000)])
  })
  expect(result.current.group.list.groups.closed[0].uid).toBe('uid-999')
  for (let row = 51; row <= 100; row++) {
    await act(async () => result.current.walk.step(1))
    expect(result.current.walk.uid).toBe(`uid-${row}`)
  }
  expect(result.current.walk.canStep(1)).toBe(false)
})

it('steps onto row 51 from the in-flight Closed page without waiting for page three', async () => {
  const { result, finish, id } = await startClosedPage(101)
  act(() => result.current.walk.open('uid-50'))
  act(() => result.current.walk.step(1))
  expect(result.current.walk.pending).toBe(true)
  await act(finish)
  expect(result.current.walk.uid).toBe('uid-51')
  expect(result.current.walk.place).toEqual({ index: 51, total: 101 })
  for (let row = 52; row <= 100; row++) {
    act(() => result.current.walk.step(1))
    expect(result.current.walk.uid).toBe(`uid-${row}`)
  }
  await act(async () => {
    result.current.walk.step(1)
    await Promise.resolve()
    landClosed(id, [closedRow(id, 101)], 101)
  })
  expect(result.current.walk.uid).toBe('uid-101')
})

function useBotWalk(bot: Bot, filter: BotItemFilter) {
  const items = useBotItems(filter.chatIds ? null : bot)
  const list = useBotItemsShownList(bot, items.read, filter, 10_000, 'e1')
  return { list, walk: useBotItemWalk(list, bot.id), retry: items.retry }
}

it.each(['bot', 'group'])(
  'keeps a queued Closed page across a %s refresh moving the cursor',
  async (view) => {
    const id = `refresh-${view}`
    const bot = { ...largeBots[0], id }
    const members = [bot]
    const chats = () => ['chat-home']
    const { result } =
      view === 'bot'
        ? renderHook(() => useBotWalk(bot, { ...FILTER, chatIds: chats() }))
        : renderHook(() => {
            const { readers, list } = useBotGroupItems(members, FILTER, 10_000, chats)
            return { readers, list, walk: useBotItemWalk(list, id) }
          })
    if ('readers' in result.current) {
      render(result.current.readers)
    }
    await act(async () => landClosed(id, closedRows(id, 1), 100, '950:50'))
    emitBotsChangedWindowEvent('local', { botIds: [id], kinds: ['items'] })
    const more = result.current.list.loadMoreClosed!()
    await act(async () => landClosed(id, closedRows(id, 2), 99, '949:51'))
    act(() => result.current.walk.open('uid-51'))
    expect(result.current.walk.place).toEqual({ index: 50, total: 99 })
    await act(async () => {
      landClosed(id, closedRows(id, 52, 49), 99)
      await more
    })
    await act(async () => result.current.walk.step(1))
    expect(result.current.walk.uid).toBe('uid-52')
    expect(result.current.walk.place).toEqual({ index: 51, total: 99 })

    // Closing more items brings back a cursor without reviving the last page.
    emitBotsChangedWindowEvent('local', { botIds: [id], kinds: ['items'] })
    const first = [closedRow(id, 101, 2000), ...closedRows(id, 1, 49)]
    await act(async () => landClosed(id, first, 101, '951:49'))
    await act(async () => landClosed(id, closedRows(id, 50), 101, '901:99'))
    expect(result.current.list.closedEnded).toBe(false)
    expect(result.current.list.pendingClosed?.()).toEqual([])
  }
)

it.each(['during', 'after'])(
  'resumes Next %s an interrupted Show more at row 100',
  async (when) => {
    const id = `interrupted-${when}`
    const bot = { ...largeBots[0], id }
    const { result } = renderHook(() => useBotWalk(bot, FILTER))
    await act(async () => {
      await Promise.resolve()
      landClosed(id, closedRows(id, 1), 150, '950:50')
    })
    await act(async () => {
      const more = result.current.list.loadMoreClosed!()
      await Promise.resolve()
      landClosed(id, closedRows(id, 51), 150, '900:100')
      await more
    })
    const refreshed = [closedRow(id, 1, 2000), ...closedRows(id, 2, 49)]
    act(() => result.current.retry())
    const interrupted = result.current.list.loadMoreClosed!()
    await act(async () => {
      await Promise.resolve()
      landClosed(id, refreshed, 150, '950:50')
    })
    if (when === 'during') {
      act(() => result.current.walk.open('uid-100'))
      act(() => result.current.walk.step(1))
    }
    await act(async () => {
      result.current.retry()
      landClosed(id, closedRows(id, 51), 150, '900:100')
      expect(await interrupted).toMatchObject({
        items: [],
        more: true,
        read: { nextClosedCursor: '900:100' }
      })
    })
    if (when === 'after') {
      expect(result.current.list.pendingClosed()).toEqual([])
      act(() => result.current.walk.open('uid-100'))
      await act(async () => result.current.walk.step(1))
    }
    expect(result.current.walk.pending).toBe(true)
    await act(async () => landClosed(id, refreshed, 150, '950:50'))
    await act(async () => landClosed(id, closedRows(id, 101), 150))
    expect(result.current.walk.uid).toBe('uid-101')
  }
)

it('produces no new member report on an idle member refresh or a 60 s clock tick', async () => {
  const idleBot: Bot = { ...largeBots[0], id: 'idle-bot', name: 'Idle' }
  const idleMembers: readonly Bot[] = [idleBot]
  const idleActivity: { activity: BotActivityRead } = {
    activity: { workers: [], inProgress: [], completed: [], automations: [], waits: [] }
  }
  let latest: BotGroupItems | null = null
  const readLatest = (): BotGroupItems | null => latest
  const view = render(
    <GroupItemsHarness
      members={idleMembers}
      now={10_000}
      onResult={(value) => {
        latest = value
      }}
    />
  )

  await waitFor(() => {
    expect(rpcResolvers.items.get('idle-bot')?.length ?? 0).toBeGreaterThanOrEqual(1)
    expect(rpcResolvers.chatTree.get('idle-bot')?.length ?? 0).toBeGreaterThanOrEqual(1)
    expect(rpcResolvers.activity.get('idle-bot')?.length ?? 0).toBeGreaterThanOrEqual(1)
  })
  for (const resolve of rpcResolvers.items.get('idle-bot')?.splice(0) ?? []) {
    resolve({ items: [], counts: {}, seenEventId: 'e1' })
  }
  for (const resolve of rpcResolvers.chatTree.get('idle-bot')?.splice(0) ?? []) {
    resolve({ chats: [], workspaceChats: {} })
  }
  for (const resolve of rpcResolvers.activity.get('idle-bot')?.splice(0) ?? []) {
    resolve(idleActivity)
  }

  await waitFor(() => {
    expect(readLatest()?.ready).toBe(true)
  })
  const settledRead = readLatest()!.reads[0]

  // Idle activity + chatTree refresh produces fresh objects with empty results: no new MemberRead.
  act(() =>
    emitBotsChangedWindowEvent('local', { botIds: ['idle-bot'], kinds: ['automations', 'chats'] })
  )
  await waitFor(() => {
    expect(rpcResolvers.activity.get('idle-bot')?.length ?? 0).toBeGreaterThanOrEqual(1)
    expect(rpcResolvers.chatTree.get('idle-bot')?.length ?? 0).toBeGreaterThanOrEqual(1)
  })
  for (const resolve of rpcResolvers.activity.get('idle-bot')?.splice(0) ?? []) {
    resolve({
      activity: { workers: [], inProgress: [], completed: [], automations: [], waits: [] }
    })
  }
  for (const resolve of rpcResolvers.chatTree.get('idle-bot')?.splice(0) ?? []) {
    resolve({ chats: [], workspaceChats: {} })
  }
  await act(async () => {
    await Promise.resolve()
  })
  expect(readLatest()!.reads[0]).toBe(settledRead)

  // 60 s clock tick produces no new MemberRead either.
  view.rerender(
    <GroupItemsHarness
      members={idleMembers}
      now={70_000}
      onResult={(value) => {
        latest = value
      }}
    />
  )
  await act(async () => {
    await Promise.resolve()
  })
  expect(readLatest()!.reads[0]).toBe(settledRead)
})

it('surfaces chat-tree failure with retry in group scope so an itemless worker approval is not silently dropped', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  const workerBot: Bot = { ...largeBots[0], id: 'worker-bot', name: 'Kestrel' }
  const members: readonly Bot[] = [workerBot]
  const chatIdsOf = (): readonly string[] => ['room-harbor']
  rpcResolvers.failNextChatTree.add('worker-bot')

  let latest: BotGroupItems | null = null
  const readLatest = (): BotGroupItems | null => latest
  render(
    <GroupItemsHarness
      members={members}
      chatIdsOf={chatIdsOf}
      onResult={(value) => {
        latest = value
      }}
    />
  )

  await waitFor(() => {
    expect(rpcResolvers.items.get('worker-bot')?.length ?? 0).toBeGreaterThanOrEqual(1)
    expect(rpcResolvers.activity.get('worker-bot')?.length ?? 0).toBeGreaterThanOrEqual(1)
  })
  for (const resolve of rpcResolvers.items.get('worker-bot')?.splice(0) ?? []) {
    resolve({ items: [], counts: {}, seenEventId: 'e1' })
  }
  for (const resolve of rpcResolvers.activity.get('worker-bot')?.splice(0) ?? []) {
    resolve({
      activity: {
        workers: [
          {
            kind: 'worker',
            key: 'w-itemless',
            dispatchId: 'disp-itemless',
            title: 'Deploy Harbor',
            dot: 'permission',
            origin: { kind: 'session', label: 'Harbor' },
            paneKey: 'p1',
            workspaceId: 'ws1',
            at: 1,
            worker: null
          }
        ],
        inProgress: [],
        completed: [],
        automations: [],
        waits: []
      }
    })
  }

  // Items succeeded, but chatTree failed: panel must not report ready/empty and must expose Retry.
  await waitFor(() => {
    expect(readLatest()?.failedRetry).not.toBeNull()
  })
  expect(readLatest()!.ready).toBe(false)
  expect(readLatest()!.needs).toEqual([])

  // Retry re-requests bots.chatTree and recovers the itemless worker's pending approval.
  act(() => readLatest()!.failedRetry!())
  await waitFor(() => {
    expect(rpcResolvers.chatTree.get('worker-bot')?.length ?? 0).toBeGreaterThanOrEqual(1)
  })
  for (const resolve of rpcResolvers.chatTree.get('worker-bot')?.splice(0) ?? []) {
    resolve({
      chats: [
        {
          chatId: 'room-harbor',
          title: 'Harbor',
          origin: 'side',
          live: 'idle',
          lastActiveAt: 1,
          unread: false,
          closed: false,
          running: [
            {
              key: 'w-itemless',
              dispatchId: 'disp-itemless',
              title: 'Deploy Harbor',
              state: 'needs-you',
              startedAt: 1
            }
          ],
          runningTotal: 1,
          finished: [],
          finishedTotal: 0,
          failedTotal: 0
        }
      ],
      workspaceChats: {}
    })
  }

  await waitFor(() => {
    expect(readLatest()?.ready).toBe(true)
  })
  expect(readLatest()!.failedRetry).toBeNull()
  expect(readLatest()!.needs).toHaveLength(1)
  expect(readLatest()!.needs[0]).toMatchObject({
    kind: 'session',
    row: { kind: 'worker', key: 'w-itemless', dot: 'permission' }
  })
  expect(readLatest()!.needsYou).toBe(1)
  expect(consoleError).toHaveBeenCalled()
})

it('rejects the whole snooze batch if a captured owner leaves or changes hosts', () => {
  const local = largeBots[0]!
  const remote = stampBotHost('runtime:away', local)
  const items = [makeTestBotItem(1), makeTestBotItem(2)]
  const expected = new Map(items.map((item) => [item.uid, botRefKey(local)]))
  for (const next of [null, remote]) {
    expect(() =>
      botItemsByBot(items, (item) => (item.uid === 'uid-1' ? local : next), expected)
    ).toThrow(BotItemOwnerChanged)
  }
})
