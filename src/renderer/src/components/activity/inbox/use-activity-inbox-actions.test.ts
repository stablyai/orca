// @vitest-environment happy-dom

// Mark all read from the inbox, through the real mark sync, overlay and host refresh; only the wire is faked. Its
// failure toasts outlive the inbox they came from: Try again runs the inbox open when it is clicked, over the rows as
// they stand then, and sends nothing while none is open.
import { act, cleanup, renderHook } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots, readBotHostEpoch } from '@/lib/bot-catalog-snapshot'
import { startBotItemMarkHostSync } from '@/lib/bot-item-mark-host-sync'
import { resetBotItemMarksForBotForTest } from '@/lib/bot-item-marks-for-bot'
import {
  isBotItemReadByReadAll,
  readBotItemReadAllVersion,
  subscribeBotItemReadAll
} from '@/lib/bot-item-read-all-overlay'
import { resetBotItemsSeenForTest } from '@/lib/bot-items-seen'
import type * as RuntimeRpcCall from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { buildBotItemEntries, type BotItemsByBot } from './activity-inbox-bot-item-reads'
import { BOT_ITEM_READ_ALL_TIMEOUT_MS, resetBotItemReadAllForTest } from './activity-inbox-read-all'
import type { ActivityInboxSelection } from './activity-inbox-selection'
import { useActivityInboxActions } from './use-activity-inbox-actions'

type CallOptions = { beforeSend?: () => void }

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<typeof RuntimeRpcCall>()),
  callRuntimeRpc: rpc
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog, sync and rows read only these fields.
const bot = { id: 'acts-1', hostId: 'local', itemsSeen: 3, itemActivityMarks: {} } as Bot
const KEY = 'local\u0000acts-1'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows read only these item fields.
const item = { uid: 'a', number: 1, othersLastEventId: 'e9', lastActivityAt: 1 } as BotItem
const itemsByBot: BotItemsByBot = new Map([
  [
    KEY,
    {
      items: [item],
      open: [item],
      seen: 3,
      landed: true,
      current: true,
      source: null,
      openSetMarkSeq: null
    }
  ]
])

/** Each Mark all read on the wire, by its `through`; the test answers each. */
const sent: string[] = []
let answers: PromiseWithResolvers<unknown>[] = []
/** Whether the host answers its list reads at once; else they wait in `lists`. */
let listsAnswer = true
let lists: PromiseWithResolvers<unknown>[] = []
// The host's list as it stands: the call never applied.
const listAnswer = { bots: [bot], itemsWatermark: true }
let stop: () => void = () => {}

beforeEach(() => {
  vi.useFakeTimers()
  sent.length = 0
  answers = []
  listsAnswer = true
  lists = []
  resetBotItemsSeenForTest()
  vi.stubGlobal('api', { ui: { set: () => Promise.resolve() } })
  rpc.mockImplementation(
    (_target, method: string, params: { readAll?: { through: string } }, options?: CallOptions) => {
      const answer = Promise.withResolvers<unknown>()
      if (method === 'bots.list') {
        if (listsAnswer) {
          answer.resolve(listAnswer)
        } else {
          lists.push(answer)
        }
        return answer.promise
      }
      options?.beforeSend?.()
      if (params.readAll) {
        sent.push(params.readAll.through)
      }
      answers.push(answer)
      return answer.promise
    }
  )
  publishBots([bot], {
    threadReplies: false,
    webhooks: undefined,
    itemsWatermark: { value: true, epoch: readBotHostEpoch('local') ?? 0, runtimeId: undefined }
  })
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  stop = startBotItemMarkHostSync()
})

afterEach(async () => {
  cleanup()
  stop()
  await vi.advanceTimersByTimeAsync(0)
  // No read outlives the test into the next one's host.
  lists.splice(0).forEach((read) => read.resolve(listAnswer))
  await vi.advanceTimersByTimeAsync(0)
  // A list read clears the host's watermark fact, which a later file sharing this worker would otherwise inherit.
  publishBots([], { threadReplies: false, webhooks: undefined })
  resetBotItemReadAllForTest()
  resetBotItemMarksForBotForTest()
  // Sonner keeps every toast in one module-wide list with no reset; emptied in place so the next test starts bare.
  toast.getHistory().splice(0)
  rpc.mockReset()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** An open inbox over the bot's list, its rows drawn as the inbox draws them: read under a Mark all read on its way. */
function openInbox() {
  return renderHook(() => {
    useSyncExternalStore(subscribeBotItemReadAll, readBotItemReadAllVersion)
    const entries = buildBotItemEntries(
      itemsByBot,
      new Map([[KEY, bot]]),
      useAppStore.getState().botItemActivityMarks,
      null
    )
    return useActivityInboxActions({
      entries,
      shownEntries: entries,
      itemsByBot,
      threadActions: {
        markThreadsRead: () => {},
        markThreadsUnread: () => {},
        markAllThreadsRead: () => {}
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Mark all read never picks.
      selection: {} as ActivityInboxSelection,
      keepListed: () => {},
      openedKey: null,
      setOpened: () => {},
      setPopoverItem: () => {}
    })
  })
}

/** The toast shown under `id`: its Try again, clicked as sonner would, inside the click's React batch. */
function clickTryAgain(id: string): void {
  const shown = toast.getHistory().find((entry) => entry.id === id)
  const action = shown && 'action' in shown ? shown.action : undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sonner passes the click event; this action reads none of it.
  act(() => (action as { onClick: (event: unknown) => void }).onClick({}))
}

it("a toast's Try again runs the inbox open now, and sends nothing while none is", async () => {
  const first = openInbox()
  act(() => first.result.current.markAllRead())
  await vi.advanceTimersByTimeAsync(100)
  expect(sent).toEqual(['e9'])
  answers[0].reject(
    new RuntimeRpcCallError({ id: 'r', ok: false, error: { code: 'internal', message: 'x' } })
  )
  await vi.advanceTimersByTimeAsync(0)
  first.unmount()

  clickTryAgain('activity-inbox-mark-all-read-failed')
  await vi.advanceTimersByTimeAsync(100)
  expect(sent).toEqual(['e9'])

  openInbox()
  clickTryAgain('activity-inbox-mark-all-read-failed')
  await vi.advanceTimersByTimeAsync(100)
  expect(sent).toEqual(['e9', 'e9'])
})

it("Try again during an unconfirmed call's hold lets its rows go and sends them again", async () => {
  // The host's list read after the call is slow: the rows stay held read meanwhile.
  listsAnswer = false
  const inbox = openInbox()
  act(() => inbox.result.current.markAllRead())
  await vi.advanceTimersByTimeAsync(100 + BOT_ITEM_READ_ALL_TIMEOUT_MS)
  expect(lists).toHaveLength(1)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)

  clickTryAgain('activity-inbox-mark-all-read-unconfirmed')
  await vi.advanceTimersByTimeAsync(100)
  expect(sent).toEqual(['e9', 'e9'])
  // Read again under the fresh call.
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
})
