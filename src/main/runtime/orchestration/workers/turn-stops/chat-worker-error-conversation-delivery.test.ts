import { afterEach, expect, it } from 'vitest'
import type { ExternalConversationLink } from '../../../../../shared/connectors/external-conversation-link'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { ChatTurns } from '../../../../external-conversations/external-conversation-chat-turns'
import type { ConversationEvent } from '../../../../external-conversations/external-conversation-events'
import { chatMailPlace } from '../../../../external-conversations/external-conversation-links'
import type { ExternalConversationLinkStore } from '../../../../external-conversations/external-conversation-link-index'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import { structuredMailMessage } from '../../mailbox/structured-mail/structured-mail-source'
import { escalateChatWorkerError } from './chat-worker-error-escalation'

// A request-linked worker errors without reporting: the bot's reopened turn answers where it was asked.

const BOT = testOrcaSessionId('8d2e4f60-1a3b-4c5d-9e7f-0a1b2c3d4e5f')
const OTHER_BOT = testOrcaSessionId('5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e')
const WORKER = testOrcaSessionId('3c1f7a2e-9b4d-4e6a-8f20-6d5b1c9e7a41')
const THREAD: ExternalConversationLink = {
  source: 'slack',
  externalId: 'T0TEAM:C0CHANNEL:1.0:U0BOT',
  sessionId: 'bot-thread-chat',
  agent: 'claude',
  paneKey: 'pane-thread',
  bot: { kind: 'bot', botId: 'bot-1' },
  place: '#eng',
  createdAt: 0
}
const DM: ExternalConversationLink = {
  source: 'slack',
  externalId: 'T0TEAM:D0OWNER:D0OWNER:U0BOT',
  sessionId: 'bot-dm-chat',
  agent: 'claude',
  paneKey: 'pane-dm',
  bot: { kind: 'bot', botId: 'bot-1' },
  opener: { role: 'owner', dm: true },
  createdAt: 0
}
const WORKSPACE = { externalConversations: [THREAD, DM] }
const links: ExternalConversationLinkStore = {
  getWorktreeMeta: (id) => (id === 'wt' ? WORKSPACE : undefined),
  setWorktreeMeta: () => {},
  getRepos: () => [],
  getAllWorktreeMeta: () => ({ wt: WORKSPACE })
}
const FINAL = 'The worker failed, so I retried it; I will post the fix here.'

let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
})

/** The one escalation Orca sends when the worker's turn errors, as the bot chat bound to `link` reads it. */
async function workerErrorMail(
  link: ExternalConversationLink,
  creator: OrcaSessionId,
  turnSource?: 'connector',
  settledBeforeDelivery = false
): Promise<{ opener: AgentJournalMessageItem; answersThere: boolean | undefined }> {
  const database = new OrchestrationDb(':memory:')
  db = database
  // A bot chat coordinates as its Orca session, as a chat caller's Dispatch records it.
  const run = database.createRun({
    objective: 'answer the thread',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: BOT
  })
  const task = database.createTask({ runId: run.id, spec: 'fix the build' })
  const dispatch = database.createDispatchContext({
    taskId: task.id,
    assigneeHandle: formatOrcaSessionAddress(WORKER),
    creator: { kind: 'session', orcaSessionId: creator, ...(turnSource ? { turnSource } : {}) },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  const deps = { getDb: () => database, notify: () => {}, isWaitingForMail: () => false }
  const failure = {
    sessionId: WORKER,
    agent: 'claude',
    kind: 'turn' as const,
    id: 'turn-1',
    outcome: 'failure' as const,
    read: async () => undefined
  }
  await escalateChatWorkerError(failure, deps)
  // The same failure seen again is the same report.
  await escalateChatWorkerError(failure, deps)
  const mail = database.db
    .prepare('SELECT id FROM messages WHERE to_handle = ?')
    .all(`run:${run.id}`)
  expect(mail).toHaveLength(1)
  const message = database.getMessageById(String(mail[0]!.id))!
  expect(message.type).toBe('escalation')
  if (settledBeforeDelivery) {
    // Delivery can be held past settlement: only the report's own record still names its worker.
    database.failDispatch(dispatch.id, 'worker errored')
  }
  let answersThere: boolean | undefined
  const { body } = structuredMailMessage({
    db: database,
    mailboxHandle: `run:${run.id}`,
    dispatchId: null,
    message,
    cliCommand: 'orca',
    senderSnapshot: () => ({ name: 'worker', agent: null }),
    followUp: undefined,
    sessionId: link.sessionId,
    conversationPlace: (from) => {
      const place = chatMailPlace(links, link.sessionId, from)
      answersThere = place?.answersThere
      return place
    }
  })
  return { opener: body, answersThere }
}

/** The bot's turn that mail opened ends with FINAL; what events its conversation hears. */
async function endTurn(link: ExternalConversationLink, opener: AgentJournalMessageItem) {
  const events: ConversationEvent[] = []
  let read = false
  const chats = new ChatTurns({
    setTimer: () => ({ cancel: () => {} }),
    now: () => 10,
    workerActivities: async () => null,
    linkedFor: () => ({ link, workspace: { worktreeId: 'wt', sshHostId: null } }),
    emit: (event) => events.push(event),
    readHookRow: () => null,
    pendingPrompt: () => null,
    // Mail opened it in Orca; nothing in the conversation did.
    chatTurnOrigin: () => 'local',
    chatTurnDelivered: () => false,
    chatTurnDelivery: () => undefined,
    chatTurnWaiting: () => false,
    runningTurnReported: () => false,
    workLinks: async () => [],
    promptsAudience: () => true,
    turnOpener: () => null,
    asyncQuestionOpener: () => null,
    keepAdoptedTurn: () => {}
  })
  chats.news({
    kind: 'turn-ended',
    sessionId: link.sessionId,
    outcome: 'success',
    readTurn: async () => {
      read = true
      return {
        lastAssistantMessage: FINAL,
        opener: { itemId: 'mail', revision: 0, sequence: 3, observedAt: 3, body: opener },
        stamps: []
      }
    },
    at: 10
  })
  await expect.poll(() => read).toBe(true)
  await new Promise((resolve) => setImmediate(resolve))
  return events
}

it.each([
  ['Slack thread', THREAD, false],
  ['dedicated Slack DM', DM, false],
  ['Slack thread, after its Dispatch settled', THREAD, true]
])(
  "a connector-started worker's error report sends the bot's final words to its %s",
  async (_, link, settled) => {
    const { opener, answersThere } = await workerErrorMail(link, BOT, 'connector', settled)
    expect(answersThere).toBe(true)
    expect(await endTurn(link, opener)).toEqual([
      expect.objectContaining({
        kind: 'turn-ended',
        origin: 'delivery',
        lastAssistantMessage: FINAL
      })
    ])
  }
)

it.each([
  // Started from an Orca-only chat: no conversation asked for it.
  ['an Orca-started worker', BOT, undefined],
  // Another coordinator started it: the Run's coordinator can't prove the worker is its own.
  ["another coordinator's worker", OTHER_BOT, 'connector' as const]
])("keeps the bot's final words in Orca after %s errors", async (_, creator, turnSource) => {
  const { opener, answersThere } = await workerErrorMail(THREAD, creator, turnSource)
  expect(answersThere).toBe(false)
  expect(await endTurn(THREAD, opener)).toEqual([])
})
