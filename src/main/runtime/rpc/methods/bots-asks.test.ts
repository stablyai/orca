import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalResolution } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { migrateJournalDomainSchema } from '../../../native-chat/agent-session-journal/database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../../../native-chat/agent-session-journal/items/journal-domain-current-item'
import { runJournalTransaction } from '../../../native-chat/agent-session-journal/database/journal-database'
import { readJournalSqlPoint } from '../../../native-chat/agent-session-journal/journal-sql-point-read'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { scaleRecord } from '../../agent-session/records/agent-session-scale.test-fixture'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { botToolRelay } from '../../../bots/tool-relay/bot-tool-relay'
import { BOT_TOKEN_ENDED } from '../../../bots/access/bot-of-caller'
import type { RpcContext } from '../core'
import { BOT_ASKS_METHOD, readBotAsks } from './bots-asks'

const CHAT = testOrcaSessionId('00000000-0000-4000-8000-0000000000a1')
const SIDE_CHAT = testOrcaSessionId('00000000-0000-4000-8000-0000000000a2')
const LOOK = testOrcaSessionId('00000000-0000-4000-8000-0000000000a3')
const OTHER_BOT_CHAT = testOrcaSessionId('00000000-0000-4000-8000-0000000000b1')
// A legacy chat not yet converted to SQL has no epoch, so nothing of it is readable.
const UNCONVERTED = testOrcaSessionId('00000000-0000-4000-8000-0000000000a4')

const resolved: AgentJournalResolution = {
  state: 'resolved',
  selectedOptionId: 'a',
  resolvedBy: 'phone',
  resolvedAt: 1
}

function journal(asks: readonly { sessionId: string; question: string; at: number }[]) {
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  const state =
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
    VALUES(?,'workspace','epoch',100,1)`)
  for (const sessionId of new Set(asks.map((ask) => ask.sessionId))) {
    state.run(sessionId)
  }
  runJournalTransaction(db, () => {
    for (const [index, ask] of asks.entries()) {
      const clientMessageId = `claude-prompt:${ask.sessionId}:${index}`
      writeJournalDomainCurrentItem(
        db,
        { sessionId: ask.sessionId, epoch: 'epoch' },
        {
          item: {
            itemId: agentJournalItemKey({ provider: 'orca', clientMessageId }),
            revision: 1,
            sequence: index + 1,
            observedAt: ask.at,
            body: { kind: 'question', question: ask.question, options: [], resolution: resolved }
          },
          hidden: false,
          ownerFence: 1
        }
      )
    }
  })
  return {
    readers: {
      point: async (request: Parameters<typeof readJournalSqlPoint>[1]) =>
        readJournalSqlPoint(db, request)
    },
    sessionEpoch: async (sessionId: string) => (sessionId === UNCONVERTED ? null : 'epoch')
  }
}

describe('readBotAsks', () => {
  it("lists only the bot's own readable chats' asks, newest first, never its background runs", async () => {
    const home = folderWorkspaceKey('home-a')
    const records = [
      scaleRecord(CHAT, home),
      scaleRecord(SIDE_CHAT, home),
      scaleRecord(LOOK, home),
      scaleRecord(UNCONVERTED, home),
      scaleRecord(OTHER_BOT_CHAT, folderWorkspaceKey('home-b'))
    ].map(agentSessionConversationView)
    const database = journal([
      { sessionId: CHAT, question: 'Ship it?', at: 10 },
      { sessionId: SIDE_CHAT, question: 'Rename it?', at: 30 },
      { sessionId: LOOK, question: 'Look around?', at: 40 },
      { sessionId: OTHER_BOT_CHAT, question: 'Not mine?', at: 50 },
      { sessionId: CHAT, question: 'Which branch?', at: 20 }
    ])
    const asks = await readBotAsks(
      {
        getRecord: (id) => records.find((record) => record.sessionId === id) ?? null,
        listRecords: () => records
      },
      database,
      { botOfLook: (id) => (id === LOOK ? 'bot-a' : null), botOfTidyUp: () => null },
      { folderWorkspaceId: 'home-a' }
    )
    expect(asks.map(({ chatId, question, state }) => [chatId, question, state])).toEqual([
      [SIDE_CHAT, 'Rename it?', 'answered'],
      [CHAT, 'Which branch?', 'answered'],
      [CHAT, 'Ship it?', 'answered']
    ])
  })
})

describe('bots.asks', () => {
  afterEach(() => {
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
  })

  /** Bot a and bot b each have one chat; only `token-a` was handed to a bot run (bot a's). */
  function call(params: unknown, pairedDeviceId?: string) {
    vi.spyOn(botToolRelay, 'botOf').mockImplementation((token) =>
      token === 'token-a' ? 'bot-a' : null
    )
    const records = [
      scaleRecord(CHAT, folderWorkspaceKey('home-a')),
      scaleRecord(OTHER_BOT_CHAT, folderWorkspaceKey('home-b'))
    ].map(agentSessionConversationView)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.asks reads only the host's store and journal.
    const host = {
      deps: {
        store: {
          getConversation: (id: string) => records.find((record) => record.sessionId === id),
          listConversations: () => records,
          getVisibleSessionTabIndex: () => ({ present: false, sessionIds: [] })
        },
        journalDatabase: journal([
          { sessionId: CHAT, question: 'Mine?', at: 10 },
          { sessionId: OTHER_BOT_CHAT, question: 'Not mine?', at: 20 }
        ])
      }
    } as unknown as StructuredAgentSessionHost
    setStructuredAgentSessionHost(host)
    const bots = [
      { id: 'bot-a', name: 'a', folderWorkspaceId: 'home-a' },
      { id: 'bot-b', name: 'b', folderWorkspaceId: 'home-b' }
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.asks reads only these runtime members.
    const context = {
      pairedDeviceId,
      runtime: {
        bots: { assertEnabled: () => {}, enabled: () => true, list: () => bots },
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
        ensureStructuredAgentSessionHost: async () => {}
      }
    } as unknown as RpcContext
    return BOT_ASKS_METHOD.handler(BOT_ASKS_METHOD.params.parse(params), context)
  }

  it("names the bot by its run's token and lists only that bot's asks", async () => {
    const result = await call({ botToken: 'token-a' })
    expect(result.bot).toBe('a')
    expect(result.asks.map(({ question }) => question)).toEqual(['Mine?'])
  })

  it('never takes the bot from a chat id the caller names', async () => {
    await expect(call({ callerSessionId: OTHER_BOT_CHAT })).rejects.toThrow(
      'a bot lists only its own asks'
    )
  })

  it('refuses an ended token and a paired device', async () => {
    await expect(call({ botToken: 'token-gone' })).rejects.toThrow(BOT_TOKEN_ENDED)
    await expect(call({ botToken: 'token-a' }, 'phone')).rejects.toThrow(
      'a bot lists only its own asks'
    )
  })
})
