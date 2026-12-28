// @vitest-environment happy-dom
// Guards PR #49171: a host's bots change rereads only the bots a view still shows, so
// tools views opened and closed earlier cost the host no reads, and a finished check outlives them.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import type { BotChangeScope } from '../../../../../shared/bots/core/bot-change-scope'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { retryBotToolCheck } from '@/lib/bots/settings/bot-tools-revision'
import { readFinishedTools, useBotToolRecheck, useBotTools } from './bot-tool-checks'
import { retryToolsFor, toolRevisionFor } from './bot-tool-reads'

let lists = 0
const checks: { bot: BotRef; scope: string; signal: AbortSignal }[] = []
let delayed: Promise<unknown> | undefined
vi.mock('@/lib/bot-hosts', async () => {
  const { wrapIo } = await import('#shared/testing/operation-count.test-support')
  return {
    botRefKey: (bot: { hostId: string; id: string }) => `${bot.hostId}:${bot.id}`,
    isSameBot: (a: { hostId: string; id: string }, b: { hostId: string; id: string }) =>
      a.hostId === b.hostId && a.id === b.id,
    callBotRpc: wrapIo(
      'rpc',
      async (
        bot: BotRef,
        method: string,
        params: { scope: string },
        options: { signal: AbortSignal }
      ) => {
        if (method === 'bots.tools.problems') {
          checks.push({ bot, scope: params.scope, signal: options.signal })
          return delayed ?? { problems: { app: { kind: 'sign-in' } } }
        }
        if (method === 'bots.tools.list') {
          lists += 1
        }
        if (bot.id === 'signed-in') {
          const signIn = { state: 'signed-in', limited: false }
          return { own: [{ name: 'app', detail: 'https://app', remote: false, signIn }] }
        }
        return {
          own: bot.id.startsWith('checked')
            ? [{ name: 'app', detail: 'https://app', remote: true }]
            : []
        }
      }
    )
  }
})
let listed: { id: string }[] = []
let roster: (BotRef & { agent: string })[] = []
vi.mock('@/lib/bot-catalog', () => ({ useBots: () => roster, readHostBots: () => listed }))

afterEach(cleanup)

let opened = 0
const viewOf = () => {
  const id = `bot-${opened++}`
  return renderHook(() => useBotTools({ hostId: 'local', id }, 'none'))
}

async function readsOnChange(
  closed: number,
  shown: number,
  scope?: BotChangeScope
): Promise<number> {
  const views = Array.from({ length: closed + shown }, viewOf)
  await act(async () => {})
  for (const view of views.slice(0, closed)) {
    view.unmount()
  }
  lists = 0
  await act(async () => emitBotsChangedWindowEvent('local', scope))
  for (const view of views.slice(closed)) {
    view.unmount()
  }
  return lists
}

it('rereads only the shown bots on a change, however many views closed before it', async () => {
  expect(await readsOnChange(10, 1)).toBe(1)
  expect(await readsOnChange(100, 1)).toBe(1)
  // The closed views from the rounds above were forgotten, not kept to read again.
  expect(await readsOnChange(0, 0)).toBe(0)
})

it('rereads no shown bot on a change the host scoped to another bot', async () => {
  const elsewhere: BotChangeScope = { botIds: ['another-bot'], kinds: ['settings'] }
  expect(await readsOnChange(0, 10, elsewhere)).toBe(0)
  expect(await readsOnChange(0, 100, elsewhere)).toBe(0)
})

// Guards PR #75510: Check again shares one list and two scopes regardless of unrelated readers.
it('keeps the retry RPC budget constant as other bots open', async () => {
  const io = countIo()
  try {
    await expectIoAtScale(
      async (size) => {
        const bot: BotRef = { hostId: 'local', id: `checked-scale-${size}` }
        Array.from({ length: size }, viewOf)
        renderHook(() => [useBotTools(bot), useBotTools(bot, 'apps'), useBotTools(bot)])
        await act(async () => {})
        return bot
      },
      async (bot) => {
        await act(async () => retryToolsFor(bot))
      },
      { n: 10, ceiling: { fs: 0, rpc: 3, sql: 0 }, io, cleanup }
    )
  } finally {
    io.restore()
  }
})

it('retries both scopes once and keeps other bots and hosts running', async () => {
  const bot: BotRef = { hostId: 'local', id: 'checked-target' }
  const other: BotRef = { ...bot, id: 'checked-neighbor' }
  const remote: BotRef = { ...bot, hostId: 'ssh:other' }
  const old = Promise.withResolvers<unknown>()
  delayed = old.promise
  checks.length = 0
  const views = renderHook(() => ({
    tools: useBotTools(bot),
    duplicate: useBotTools(bot),
    apps: useBotTools(bot, 'apps'),
    badge: useBotTools(bot, 'finished'),
    list: useBotTools(bot, 'none'),
    neighbor: useBotTools(other),
    remote: useBotTools(remote)
  }))
  await act(async () => {})
  delayed = undefined
  const before = views.result.current
  expect(checks).toHaveLength(4)
  expect(readFinishedTools(bot).status).toBe('ready')
  await act(async () => {
    retryToolsFor(bot)
    retryToolsFor(bot)
    expect(readFinishedTools(bot).status).toBe('loading')
    expect(readFinishedTools(remote).status).toBe('ready')
  })
  expect(
    checks
      .slice(4)
      .map(({ scope }) => scope)
      .sort()
  ).toEqual(['all', 'remote'])
  for (const check of checks.slice(0, 4)) {
    expect(check.signal.aborted).toBe(botRefKey(check.bot) === botRefKey(bot))
  }
  expect(views.result.current.neighbor.view).toBe(before.neighbor.view)
  expect(views.result.current.remote.view).toBe(before.remote.view)
  await act(async () => old.resolve({ problems: {} }))
  const after = views.result.current
  expect(after.badge.view).toMatchObject({ problems: { app: { kind: 'sign-in' } } })
  expect(after.tools.view).toMatchObject({ problems: { app: { kind: 'sign-in' } } })
  expect(after.tools.view).toEqual(after.duplicate.view)
  expect(after.neighbor.view).toMatchObject({ problems: {} })
  expect(after.remote.view).toMatchObject({ problems: {} })

  lists = 0
  await act(async () => retryBotToolCheck())
  expect(lists).toBe(3)
})

// Its list shows no problem for a tool Orca signs in to mid-check, just like a passed check.
it('keeps a signed-in tool checking through a list reread until the check settles', async () => {
  const bot = { hostId: 'local', id: 'signed-in', agent: 'codex' } as const
  const row = renderHook(() => {
    const { view } = useBotTools(bot)
    const ready = view.status === 'ready' ? view : undefined
    return useBotToolRecheck(bot, ready?.problems.app, ready?.checking === true)
  })
  await act(async () => {})
  const held = Promise.withResolvers<unknown>()
  delayed = held.promise
  await act(async () => row.result.current.run())
  expect(row.result.current.busy).toBe(true)
  await act(async () => emitBotsChangedWindowEvent('local'))
  expect(row.result.current.busy).toBe(true)
  await act(async () => held.resolve({ problems: {} }))
  delayed = undefined
  expect(row.result.current.busy).toBe(false)
})

it('keeps the requested revision through mixed cleanup at capacity and forgets evicted reads', async () => {
  const bot: BotRef = { hostId: 'local', id: 'checked-oldest' }
  const key = botRefKey(bot)
  const mixed = renderHook(() => [useBotTools(bot), useBotTools(bot, 'finished')])
  await act(async () => {})
  const closed = Array.from({ length: 64 }, viewOf)
  await act(async () => {})
  for (const view of closed) {
    view.unmount()
  }
  lists = 0
  let requested = 0
  await act(async () => {
    retryToolsFor(bot)
    requested = toolRevisionFor(key)
  })
  expect(toolRevisionFor(key)).toBe(requested)
  expect(lists).toBe(1)
  mixed.unmount()
  retryToolsFor(bot)
  expect(readFinishedTools(bot).status).toBe('loading')
  expect(lists).toBe(1)
  const badge = renderHook(() => useBotTools(bot, 'finished'))
  await act(async () => {})
  expect(lists).toBe(2)
  expect(badge.result.current.view).toMatchObject({ problems: {} })
  badge.unmount()
  const newer = Array.from({ length: 64 }, viewOf)
  await act(async () => {})
  for (const view of newer) {
    view.unmount()
  }
  lists = 0
  const coldRevision = toolRevisionFor(key)
  retryToolsFor(bot)
  expect(toolRevisionFor(key)).toBe(coldRevision)
  expect(readFinishedTools(bot).status).toBe('loading')
  expect(lists).toBe(0)
  renderHook(() => useBotTools(bot, 'none'))
  await act(async () => {})
  expect(lists).toBe(1)
})

it('starts one check when an agent change evicts a retried bot at capacity', async () => {
  const bot: BotRef = { hostId: 'local', id: 'checked-agent-change' }
  const mixed = renderHook(() => [useBotTools(bot, 'apps'), useBotTools(bot, 'finished')])
  await act(async () => {})
  await act(async () => retryToolsFor(bot))
  const closed = Array.from({ length: 64 }, viewOf)
  await act(async () => {})
  for (const view of closed) {
    view.unmount()
  }
  lists = 0
  checks.length = 0
  delayed = new Promise(() => {})
  roster = [{ ...bot, agent: 'codex' }]
  await act(async () => mixed.rerender())
  delayed = undefined
  roster = []
  expect(lists).toBe(1)
  expect(checks.map(({ scope, signal }) => [scope, signal.aborted])).toEqual([['remote', false]])
})
