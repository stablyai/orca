import { afterAll, afterEach, describe, expect, it } from 'vitest'
import type { BotRequestAsker } from '../../../shared/bots/access/bot-acts-for'
import type { BotAccountShare } from '../../../shared/bots/bot-team-shares'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botHomeOfChat } from '../access/bot-conversation-acts-for'
import { botItemChatOpenTarget } from './bot-mail-chat'
import type { BotItemRecord } from '../items/bot-items-schema'
import { makeTestBot } from '../bot.test-fixture'

const mailDb = new OrchestrationDb(':memory:')
afterAll(() => mailDb.close())

// Orca session ids, so a /clear chain resolves to its root.
const ALICE_SIDE = '00000000-0000-4000-8000-0000000000a1'
const ALICE_SIDE_CLEARED = '00000000-0000-4000-8000-0000000000a2'
const ALICE_HOME = '00000000-0000-4000-8000-0000000000b1'
const ALICE_HOME_CLEARED = '00000000-0000-4000-8000-0000000000b2'
const OWNER_SIDE = '00000000-0000-4000-8000-0000000000c1'
const UNRECORDED = '00000000-0000-4000-8000-0000000000d1'

const alice: BotRequestAsker = {
  kind: 'person',
  source: 'orca',
  userId: 'acct-alice',
  name: 'Alice',
  workspaceId: null,
  role: 'member'
}
const ACTS_FOR: Record<string, BotRequestAsker[]> = {
  [ALICE_SIDE]: [alice],
  [ALICE_HOME]: [alice],
  [OWNER_SIDE]: [{ kind: 'owner' }]
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fallback reads only this record.
const actsForDb = {
  botConversationActsFor: {
    listBotConversationActsFor: (roots: readonly string[]) =>
      new Map(
        roots.flatMap((root) => (ACTS_FOR[root] ? [[root, { actsFor: ACTS_FOR[root] }]] : []))
      )
  }
} as unknown as OrchestrationDb
const sources = {
  getOrchestrationDb: () => actsForDb,
  getExistingOrchestrationDb: () => actsForDb,
  listAutomationRuns: () => [],
  showAutomation: () => {
    throw new Error('gone')
  }
}

function aliceShare(homeSessionId?: string): BotAccountShare {
  return {
    kind: 'account',
    shareId: 'share-alice',
    accountId: 'acct-alice',
    name: 'Alice',
    email: 'alice@example.com',
    addedAt: 1,
    acceptedAt: 2,
    ...(homeSessionId ? { homeSessionId } : {})
  }
}

/** The host's records: each chat /cleared once into its continuation. */
function installRecords(): void {
  const cleared = (sessionId: string, into: string) => ({
    sessionId,
    conversationCommand: { command: 'clear', phase: 'committed', replacementSessionId: into }
  })
  const records = [
    cleared(ALICE_SIDE, ALICE_SIDE_CLEARED),
    { sessionId: ALICE_SIDE_CLEARED },
    cleared(ALICE_HOME, ALICE_HOME_CLEARED),
    { sessionId: ALICE_HOME_CLEARED },
    { sessionId: OWNER_SIDE }
  ]
  const host = {
    deps: {
      store: {
        listConversations: () => records,
        getConversation: (id: string) => records.find((record) => record.sessionId === id),
        getVisibleSessionTabIndex: () => new Map()
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: lineage reads only the record list.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
}

describe('mail for a closed or deleted chat falls back to its person’s Home', () => {
  afterEach(() => setStructuredAgentSessionHost(null))

  it('a teammate’s chat goes to their Home, even after a /clear moved it on; others to the owner’s', () => {
    installRecords()
    const bot = makeTestBot({ chatSessionId: 'owner-home', shares: [aliceShare()] })
    expect(botHomeOfChat(sources, bot, ALICE_SIDE)).toEqual({ accountId: 'acct-alice' })
    expect(botHomeOfChat(sources, bot, ALICE_SIDE_CLEARED)).toEqual({ accountId: 'acct-alice' })
    expect(botHomeOfChat(sources, bot, OWNER_SIDE)).toBe('owner')
    expect(botHomeOfChat(sources, bot, UNRECORDED)).toBe('owner')
  })
})

describe('where an item’s answer goes', () => {
  afterEach(() => setStructuredAgentSessionHost(null))

  const ASKER = '00000000-0000-4000-8000-0000000000e1'
  const HOME = '00000000-0000-4000-8000-0000000000f1'
  const HOME_CLEARED = '00000000-0000-4000-8000-0000000000f2'
  /** The item's own chat is ALICE_SIDE, /cleared once; `closed` lists the sessions with no tab left. */
  async function answerSession(closed: string[], view: { asker?: string; gone?: true } = {}) {
    const chat = (sessionId: string, into?: string) =>
      agentSessionConversationView(
        agentSessionRecordFixture({
          sessionId,
          location: { workspaceId: folderWorkspaceKey('bot-home') },
          conversationCommand: into
            ? {
                command: 'clear',
                state: 'completed',
                phase: 'committed',
                operationId: `clear-${sessionId}`,
                callerKey: 'owner',
                replacementSessionId: into
              }
            : undefined
        })
      )
    const records = [
      chat(ALICE_SIDE, ALICE_SIDE_CLEARED),
      chat(ALICE_SIDE_CLEARED),
      chat(ASKER),
      chat(HOME, HOME_CLEARED),
      chat(HOME_CLEARED)
    ]
    const host = {
      deps: {
        store: {
          listConversations: () => records,
          getConversation: (id: string) => records.find((record) => record.sessionId === id),
          isSessionTabRetired: (id: string) => closed.includes(id)
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reach reads only the record list.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    const question = view.asker ? { askedIn: { id: view.asker, kind: 'chat' } } : null
    const runtime = {
      ...sources,
      getOrchestrationDb: () => mailDb,
      ensureStructuredAgentSessionHost: async () => {},
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
      botItems: {
        views: async () => [{ question, chat: view.gone ? { gone: true } : {} }],
        chatRootOf: (id: string) => id
      }
    }
    const { answerSessionId } = await botItemChatOpenTarget(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read uses only these ports.
      runtime as unknown as OrcaRuntimeService,
      makeTestBot({ folderWorkspaceId: 'bot-home', chatSessionId: HOME }),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read uses only the item's chat.
      { chatId: ALICE_SIDE, source: { kind: 'chat', title: null } } as BotItemRecord
    )
    return answerSessionId
  }

  it('names the live session of the chat that asked, else the item’s own, else Home', async () => {
    expect(await answerSession([])).toBe(ALICE_SIDE_CLEARED)
    expect(await answerSession([], { asker: ASKER })).toBe(ASKER)
    expect(await answerSession([ASKER], { asker: ASKER })).toBe(ALICE_SIDE_CLEARED)
    const closedSide = [ALICE_SIDE, ALICE_SIDE_CLEARED]
    expect(await answerSession(closedSide)).toBe(HOME_CLEARED)
    expect(await answerSession([], { gone: true })).toBe(HOME_CLEARED)
    expect(await answerSession([...closedSide, HOME, HOME_CLEARED])).toBeUndefined()
    expect(await answerSession([], { asker: UNRECORDED })).toBeUndefined()
  })
})
