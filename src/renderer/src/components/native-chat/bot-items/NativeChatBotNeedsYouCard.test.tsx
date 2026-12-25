// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import type { BotItem, BotItemStatus } from '#shared/bots/bot-items'
import { botItemNowStatus, useBotItemNowStatus } from './bot-item-live-read'

const BOT = { hostId: 'local' as const, id: 'bot-1' }

const host = vi.hoisted(
  (): {
    status: BotItemStatus
    waitingAsk?: string
    byUid: Record<
      string,
      { status: BotItemStatus; waitingAsk?: string; lastEventId?: string; fail?: boolean }
    >
    reads: { uid: string; page: unknown }[]
    // While set, each read waits here until the test lets it land.
    held: (() => void)[] | null
  } => ({
    status: 'needs_you',
    waitingAsk: 'e4',
    byUid: {},
    reads: [],
    held: null
  })
)

vi.mock('@/components/bots/bot-workspace', () => ({
  useBotForChat: () => BOT,
  useBotGroupForWorkspace: () => null
}))
vi.mock('@/components/bots/items/use-bot-items', () => ({
  // An Items list read, which carries no waiting ask.
  botItemLastRead: (_bot: unknown, uid: string) => readItem({ uid, status: 'working' }),
  showBotItem: (_bot: unknown, uid: string, page: unknown) => {
    host.reads.push({ uid, page })
    const entry = host.byUid[uid]
    const status = entry?.status ?? host.status
    const waitingAsk = entry ? entry.waitingAsk : host.waitingAsk
    const lastEventId = entry?.lastEventId ?? `e${host.reads.length + 10}`
    const fail = entry?.fail === true
    const shown = { item: readItem({ uid, status, waitingAsk, lastEventId }), events: [] }
    const held = host.held
    if (held) {
      return new Promise((resolve, reject) =>
        held.push(() => (fail ? reject(new Error('offline')) : resolve(shown)))
      )
    }
    return fail ? Promise.reject(new Error('offline')) : Promise.resolve(shown)
  }
}))

function readItem(fields: Pick<BotItem, 'uid' | 'status'> & Partial<BotItem>): BotItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the card reads only the item's status, the ask it waits on and its newest event.
  return { question: null, ...fields } as BotItem
}

afterEach(() => {
  cleanup()
  host.status = 'needs_you'
  host.waitingAsk = 'e4'
  host.byUid = {}
  host.reads = []
  host.held = null
})

// Reads are shared for the session, so each test asks about its own item.
let asked = 0
function newItemUid(): string {
  asked += 1
  return `item-${asked}`
}

function itemsNotice(uids: string[]): void {
  act(() => emitBotsChangedWindowEvent('local', { kinds: ['items'], itemUids: { 'bot-1': uids } }))
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function landHeldRead(): Promise<void> {
  host.held?.shift()?.()
  await settle()
}

it('botItemNowStatus only names a moved-on status from a fresh read', () => {
  expect(botItemNowStatus('waiting', { status: 'done' }, true)).toBe('done')
  expect(botItemNowStatus('waiting', { status: 'done' }, false)).toBeNull()
  expect(botItemNowStatus('waiting', { status: 'waiting' }, true)).toBeNull()
  expect(botItemNowStatus('waiting', null, true)).toBeNull()
  expect(botItemNowStatus('waiting', undefined, true)).toBeNull()
})

it('shows Now from a fresh read, hides it when a refresh fails, and updates it on the next successful notice', async () => {
  const uid = newItemUid()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    host.byUid[uid] = { status: 'done', waitingAsk: undefined, lastEventId: 'e10' }
    const { result } = renderHook(() => useBotItemNowStatus(BOT, uid, 'waiting'))
    await settle()
    expect(result.current).toBe('done')

    // The item reopened elsewhere, but the notice refresh fails: the retained Done read is
    // last-known only, so it must not keep being named current.
    host.byUid[uid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e11', fail: true }
    itemsNotice([uid])
    await settle()
    expect(result.current).toBeNull()

    host.byUid[uid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e12' }
    itemsNotice([uid])
    await settle()
    expect(result.current).toBe('working')
  } finally {
    warn.mockRestore()
  }
})

it('does not resurrect a stale Now on remount before revalidation lands', async () => {
  const uid = newItemUid()
  host.byUid[uid] = { status: 'done', waitingAsk: undefined, lastEventId: 'e10' }
  const first = renderHook(() => useBotItemNowStatus(BOT, uid, 'waiting'))
  await settle()
  expect(first.result.current).toBe('done')
  first.unmount()

  // Changed while unshown; the remount's re-read is held, so the retained Done read must
  // not be presented as current until that read lands.
  host.held = []
  host.byUid[uid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e11' }
  const second = renderHook(() => useBotItemNowStatus(BOT, uid, 'waiting'))
  expect(second.result.current).toBeNull()
  await settle()
  expect(second.result.current).toBeNull()

  await landHeldRead()
  expect(second.result.current).toBe('working')
})

it('does not resurrect Now when a read started before hide lands after the hide, until remount revalidates', async () => {
  const uid = newItemUid()
  host.byUid[uid] = { status: 'done', waitingAsk: undefined, lastEventId: 'e10' }
  const first = renderHook(() => useBotItemNowStatus(BOT, uid, 'waiting'))
  await settle()
  expect(first.result.current).toBe('done')

  // A notice refresh starts and is held in flight; the last watcher hides before it lands.
  // Landing updates the retained last-known value, but must not make it fresh again.
  host.held = []
  host.byUid[uid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e11' }
  itemsNotice([uid])
  first.unmount()
  await landHeldRead()

  // Remount after an unseen reopen: the retained value shows as Now only once the remount's
  // own held re-read lands, never from the pre-hide read.
  host.held = []
  host.byUid[uid] = { status: 'done', waitingAsk: undefined, lastEventId: 'e12' }
  // Capture every rendered value: the bug is the first render, before subscription effects
  // start revalidation and clear freshness again.
  const seen: (BotItemStatus | null)[] = []
  const second = renderHook(() => {
    const now = useBotItemNowStatus(BOT, uid, 'waiting')
    seen.push(now)
    return now
  })
  expect(seen).not.toContain('working')
  expect(second.result.current).toBeNull()
  await settle()
  expect(second.result.current).toBeNull()
  expect(seen).not.toContain('working')

  await landHeldRead()
  expect(second.result.current).toBe('done')
  expect(seen).not.toContain('working')
})
