// @vitest-environment happy-dom
import { StrictMode } from 'react'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import type { Bot } from '../../../../shared/bot-types'
import type { BotActivityRead } from '../../../../shared/bots/bot-activity-schema'
import type { BotItemFilter } from '../../../../shared/bots/bot-item-groups'
import type { BotItemsListRead } from '../../../../shared/bots/bot-item-schema'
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
    ((value: { chats: []; workspaceChats: Record<string, string> }) => void)[]
  >()
}))

function enqueueResolver<T>(map: Map<string, ((value: T) => void)[]>, botId: string): Promise<T> {
  return new Promise<T>((resolve) => {
    const queue = map.get(botId) ?? []
    queue.push(resolve)
    map.set(botId, queue)
  })
}

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn((_target: unknown, method: string, params?: { botId?: string }) => {
    const botId = params?.botId
    if (method === 'bots.activity' && botId) {
      return enqueueResolver(rpcResolvers.activity, botId)
    }
    if (method === 'bots.items.owner.list' && botId) {
      return enqueueResolver(rpcResolvers.items, botId)
    }
    if (method === 'bots.chatTree' && botId) {
      return enqueueResolver(rpcResolvers.chatTree, botId)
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
  onResult
}: {
  members: readonly Bot[]
  filter?: BotItemFilter
  onResult: (value: BotGroupItems) => void
}): React.JSX.Element {
  const result = useBotGroupItems(members, filter, 10_000)
  onResult(result)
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

  // Re-adding strict-bot-1 synchronously before its new microtask flush proves its old entry was deleted from byBot.
  view.rerender(
    <StrictMode>
      <GroupItemsHarness
        members={strictBots}
        onResult={(value) => {
          latest = value
        }}
      />
    </StrictMode>
  )
  expect(readLatest()?.reads.map((read) => read.bot.id)).toEqual(['strict-bot-0'])

  await act(async () => {
    await Promise.resolve()
  })
  view.unmount()
  expect(consoleError).not.toHaveBeenCalled()
})
