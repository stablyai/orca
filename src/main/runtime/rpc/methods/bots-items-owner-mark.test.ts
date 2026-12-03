import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { BotItemActivityMark } from '../../../../shared/bots/bot-item-activity-marks'
import { BotItemsStore } from '../../../bots/bot-items-store'
import type { RpcContext } from '../core'
import { BOT_ITEMS_OWNER_METHODS } from './bots-items-owner-methods'

const AGENT = { kind: 'bot', botId: 'mark-bot', chatId: 'chat-1' } as const
const mark = BOT_ITEMS_OWNER_METHODS.find((method) => method.name === 'bots.items.owner.mark')!

let dir: string
let items: BotItemsStore
let hostMarks: Record<string, BotItemActivityMark>
/** Runs while the handler reads which items are still in Needs you: another device's write landing then. */
let duringRead: (() => void) | null

function addItem(status: 'working' | 'needs_you'): string {
  const { uid } = items.add(
    {
      ownerBotId: AGENT.botId,
      chatId: AGENT.chatId,
      source: { kind: 'home', title: null },
      title: 'An item',
      status: 'working',
      links: []
    },
    AGENT
  )
  if (status === 'needs_you') {
    items.set(
      uid,
      {
        status: 'needs_you',
        ask: { questions: [{ prompt: 'Ship it?', options: [{ label: 'Yes' }] }] }
      },
      AGENT
    )
  }
  return uid
}

function context(): RpcContext {
  const store = {
    list: (query: Parameters<BotItemsStore['list']>[0]) => {
      duringRead?.()
      return items.list(query)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mark method reads only these runtime ports.
  return {
    caller: { kind: 'paired-device', deviceId: 'owner-phone' },
    pairedDeviceId: 'owner-phone',
    runtime: {
      bots: {
        assertEnabled: () => {},
        update: async (
          _id: string,
          fn: (bot: { itemActivityMarks: typeof hostMarks; itemsSeen: number }) => {
            itemActivityMarks: typeof hostMarks
          } | null
        ) => {
          const patch = fn({ itemActivityMarks: hostMarks, itemsSeen: 0 })
          hostMarks = patch?.itemActivityMarks ?? hostMarks
          return { itemActivityMarks: hostMarks }
        }
      },
      botItems: { store: () => store }
    }
  } as unknown as RpcContext
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-item-marks-'))
  items = BotItemsStore.open(join(dir, 'items.sqlite'))
  duringRead = null
})

afterEach(async () => {
  items.dispose()
  await rm(dir, { recursive: true, force: true })
})

it("deletes a gone item's mark only once the host's own item has left Needs you", async () => {
  const stillAsking = addItem('needs_you')
  const answered = addItem('working')
  hostMarks = { [stillAsking]: { unread: 5 }, [answered]: { cleared: 3 } }
  // A device whose list was read before `stillAsking` reached it infers both are gone.
  await mark.handler(
    {
      botId: AGENT.botId,
      marks: {},
      prunes: {
        [stillAsking]: { from: { unread: 5 }, to: null, gone: true },
        [answered]: { from: { cleared: 3 }, to: null, gone: true }
      }
    },
    context()
  )
  expect(hostMarks).toEqual({ [stillAsking]: { unread: 5 } })
})

it('keeps a mark another device wrote after the prune observed it, even one written mid-call', async () => {
  const answered = addItem('working')
  const reopened = addItem('working')
  hostMarks = { [answered]: { cleared: 3 }, [reopened]: { cleared: 3 } }
  // The item came back to Needs you and another device re-marked it before this device's queued prune landed.
  hostMarks[answered] = { cleared: 3, unread: 9 }
  // And one written while the handler reads the items, between its check and its write.
  duringRead = () => {
    hostMarks = { ...hostMarks, [reopened]: { seen: 8 } }
    duringRead = null
  }
  await mark.handler(
    {
      botId: AGENT.botId,
      marks: {},
      prunes: {
        [answered]: { from: { cleared: 3 }, to: null, gone: true },
        [reopened]: { from: { cleared: 3 }, to: null, gone: true }
      }
    },
    context()
  )
  expect(hostMarks).toEqual({ [answered]: { cleared: 3, unread: 9 }, [reopened]: { seen: 8 } })
})

it("applies a live item's cleanup after the same call's edits, and only while it still holds", async () => {
  const live = addItem('needs_you')
  const edited = addItem('needs_you')
  hostMarks = { [live]: { seen: 4, unread: 4 }, [edited]: { seen: 2 } }
  await mark.handler(
    {
      botId: AGENT.botId,
      // An explicit read in the same call wins over the cleanup computed before it.
      marks: { [edited]: { seen: 6 } },
      prunes: {
        [live]: { from: { seen: 4, unread: 4 }, to: { seen: 4 } },
        [edited]: { from: { seen: 2 }, to: null }
      }
    },
    context()
  )
  expect(hostMarks).toEqual({ [live]: { seen: 4 }, [edited]: { seen: 6 } })
})
