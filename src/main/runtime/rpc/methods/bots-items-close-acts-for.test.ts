// Security invariant: a close keeps whom its item was added for when the add could tell, else whom
// its chat acts for, read without opening a conversation, and never the owner when Orca can't tell.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { BotRequestAsker } from '../../../../shared/bots/access/bot-acts-for'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { journalCloseLabel } from '../../../bots/bot-memory-journal'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { closingChatActsFor } from './bots-items-close-acts-for'
import { readBotTurnStart } from './orchestration/messaging/bot-turn-origin'

const host = {
  open: new Set<string>(),
  firsts: new Map<string, AgentJournalRenderItem>(),
  newest: new Array<AgentJournalRenderItem>(),
  reads: new Array<string>(),
  hasSession: (id: string) => host.open.has(id),
  journalReads: async (id: string) => {
    host.reads.push(id)
    if (!host.open.has(id)) {
      throw new Error('opened a conversation')
    }
    return {
      promptItem: async () => host.firsts.get(id) ?? null,
      operationWindow: async () => ({
        complete: true,
        snapshot: { items: host.newest, submissions: [] }
      })
    }
  }
}
vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => host
}))
vi.mock('../../../bots/bot-chat-session', () => ({ requireStructuredHost: async () => host }))

const DANA: BotRequestAsker = {
  kind: 'person',
  source: 'slack',
  userId: 'U_DANA',
  name: 'Dana',
  workspaceId: 'T1',
  role: 'member',
  placeKind: 'public_channel'
}
const KEPT = {
  kind: 'person',
  source: 'slack',
  userId: 'U_DANA',
  name: 'Dana',
  workspaceId: null,
  role: 'member'
}
const OWNER: BotRequestAsker[] = [{ kind: 'owner' }]

function message(body: Record<string, unknown>): AgentJournalRenderItem {
  return {
    itemId: 'm1',
    revision: 0,
    sequence: 1,
    observedAt: 1,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }], ...body }
  }
}
const FROM_DANA = message({
  origin: 'connector',
  asker: {
    source: 'slack',
    userId: 'U_DANA',
    name: 'Dana',
    role: 'member',
    place: { kind: 'public_channel', id: 'C1' }
  }
})

let store: BotItemsStore
let records: Record<string, BotRequestAsker[]>
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the add and close read only these of the DB's methods.
const db = {
  getBotConversationActsFor: (id: string) => (records[id] ? { actsFor: records[id] } : undefined),
  getBotRequest: () => undefined,
  // No mail here is a handover notice.
  db: { prepare: () => ({ get: () => undefined }) }
} as unknown as OrchestrationDb
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the add-time read reads only the seam and its host.
const runtime = { getExternalConversationSeam: () => null } as unknown as OrcaRuntimeService
const items = {
  store: () => ({ madeActsFor: async (uid: string) => store.madeActsFor(uid) })
}

/** An item added by the root's newest turn, as `bots.items.add` saves it. */
async function added(root: string): Promise<string> {
  host.open.add(root)
  const { actsFor } = await readBotTurnStart(runtime, db, root, root)
  host.open.delete(root)
  host.reads.length = 0
  return store.add(
    {
      ownerBotId: 'b1',
      chatId: root,
      source: { kind: 'home', title: null },
      title: 'Ship it',
      status: 'working',
      links: [],
      ...(actsFor ? { actsFor } : {})
    },
    { kind: 'bot', botId: 'b1', chatId: root }
  ).uid
}

function closing(root: string, uid: string) {
  return closingChatActsFor(
    { runtime: { getOrchestrationDb: () => db, botItems: items } },
    { actor: { chatId: root } },
    uid
  )
}

describe('whom a close keeps its item acting for', () => {
  beforeEach(() => {
    store = BotItemsStore.open(':memory:')
    records = {}
    host.open.clear()
    host.firsts.clear()
    host.newest = []
    host.reads.length = 0
  })

  it("keeps a teammate's request relayed into Home Chat as theirs, reading no chat at close", async () => {
    records = { home: OWNER }
    host.newest = [FROM_DANA]
    const uid = await added('home')
    // A later turn of the owner's own closes it.
    host.open.add('home')
    host.firsts.set('home', message({}))
    const actsFor = await closing('home', uid)
    expect(actsFor).toEqual([{ kind: 'owner' }, KEPT])
    expect(host.reads).toEqual([])
    expect(
      journalCloseLabel({ actor: { kind: 'bot', botId: 'b1', chatId: 'home' }, actsFor })
    ).toBe('for Dana via Slack, not your owner')
  })

  it("keeps an automation run's item as the owner's even in a chat with no record", async () => {
    host.newest = [
      message({
        origin: 'automation-run',
        automationRun: { automationId: 'a1', runId: 'r1', name: 'Digest' }
      })
    ]
    expect(await closing('old', await added('old'))).toEqual(OWNER)
  })

  it('keeps a paired device Orca cannot place as the owner as someone unknown', async () => {
    records = { home: OWNER }
    host.newest = [message({ typedBy: { by: 'device', deviceId: 'd1' } })]
    expect(await closing('home', await added('home'))).toEqual([...OWNER, { kind: 'unknown' }])
  })

  it("saves nothing from a turn only a worker's report opened, so the closing chat says", async () => {
    records = { home: OWNER, request: [DANA] }
    host.newest = [
      message({
        from: { orchestration: { message: 'mail-notice', messages: [{ messageId: 'w1' }] } }
      })
    ]
    expect(await closing('request', await added('home'))).toEqual([KEPT])
    // Nor the earlier turn's opener the read falls back to, here an automation's run.
    host.newest = [
      {
        ...message({
          origin: 'automation-run',
          automationRun: { automationId: 'a1', runId: 'r1', name: 'Digest' }
        }),
        itemId: 'm0',
        sequence: 0
      },
      ...host.newest
    ]
    expect(await closing('request', await added('request'))).toEqual([KEPT])
  })

  it("falls back to main's chat record, then first message, when the add could not tell", async () => {
    // No record and the owner's own message: the add saves nothing.
    host.newest = [message({})]
    const unsaved = await added('root')
    records = { root: [DANA] }
    expect(await closing('root', unsaved)).toEqual([KEPT])
    expect(host.reads).toEqual([])
    records = {}
    host.open.add('root')
    host.firsts.set('root', FROM_DANA)
    expect(await closing('root', unsaved)).toEqual([KEPT])
  })

  it('is unknown, opening nothing, when nothing was saved and the root has no record or open chat', async () => {
    const before = store.add(
      {
        ownerBotId: 'b1',
        chatId: 'root',
        source: { kind: 'home', title: null },
        title: 'Old',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: 'b1', chatId: 'root' }
    ).uid
    host.open.add('continuation')
    expect(await closing('root', before)).toEqual([{ kind: 'unknown' }])
    expect(host.reads).toEqual([])
  })
})
