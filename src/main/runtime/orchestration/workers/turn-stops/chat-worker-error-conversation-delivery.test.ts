import { afterEach, expect, it } from 'vitest'
import {
  conversationPlaceText,
  type ExternalConversationLink
} from '../../../../../shared/connectors/external-conversation-link'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { ChatTurns } from '../../../../external-conversations/external-conversation-chat-turns'
import type { ConversationEvent } from '../../../../external-conversations/external-conversation-events'
import { isConversationReport } from '../../../../external-conversations/external-conversation-turn-opener'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import { structuredMailMessage } from '../../mailbox/structured-mail/structured-mail-source'
import { escalateChatWorkerError } from './chat-worker-error-escalation'

// A request-linked worker errors without reporting: the bot's reopened turn answers where it was asked.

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
const FINAL = 'The worker failed, so I retried it; I will post the fix here.'

let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
})

/** The one escalation Orca sends when the worker's turn errors, as the bot chat reads it. */
async function workerErrorMail(
  creator: string,
  turnSource?: 'connector',
  settledBeforeDelivery = false
) {
  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.createRun({
    objective: 'answer the thread',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const task = database.createTask({ runId: run.id, spec: 'fix the build' })
  const dispatch = database.createDispatchContext({
    taskId: task.id,
    assigneeHandle: formatOrcaSessionAddress(WORKER),
    creator: { kind: 'terminal', handle: creator, ...(turnSource ? { turnSource } : {}) },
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
    database.db
      .prepare('UPDATE dispatch_contexts SET status = ? WHERE id = ?')
      .run('failed', dispatch.id)
  }
  return (link: ExternalConversationLink) =>
    structuredMailMessage({
      db: database,
      mailboxHandle: `run:${run.id}`,
      dispatchId: null,
      message,
      cliCommand: 'orca',
      senderSnapshot: () => ({ name: 'worker', agent: null }),
      followUp: undefined,
      sessionId: link.sessionId,
      // As chatMailPlace answers for a chat bound to `link`.
      conversationPlace: (from) => ({
        place: conversationPlaceText(link),
        answersThere: isConversationReport({ kind: 'message', role: 'user', blocks: [], from })
      })
    }).body
}

/** The bot's turn that mail opened ends with FINAL; what reaches its conversation's turn end. */
async function endTurn(
  link: ExternalConversationLink,
  opener: ReturnType<Awaited<ReturnType<typeof workerErrorMail>>>
) {
  const events: ConversationEvent[] = []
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
    keepAdoptedTurn: () => {}
  })
  chats.news({
    kind: 'turn-ended',
    sessionId: link.sessionId,
    outcome: 'success',
    readTurn: async () => ({
      lastAssistantMessage: FINAL,
      opener: { itemId: 'mail', revision: 0, sequence: 3, observedAt: 3, body: opener },
      stamps: []
    }),
    at: 10
  })
  // Every read the end makes is already resolved: one macrotask drains it.
  await new Promise((resolve) => setTimeout(resolve, 0))
  return events.filter((event) => event.kind === 'turn-ended')
}

it.each([
  ['Slack thread', THREAD, 'the Slack thread in #eng', false],
  ['dedicated Slack DM', DM, 'the Slack conversation that woke you', false],
  ['Slack thread, settled before delivery', THREAD, 'the Slack thread in #eng', true],
  ['dedicated Slack DM, settled before delivery', DM, 'the Slack conversation that woke you', true]
])(
  "a connector-started worker's error report sends the bot's final words to its %s",
  async (_, link, place, settled) => {
    const mail = await workerErrorMail('term_coordinator', 'connector', settled)
    const body = mail(link)
    const text = body.blocks.map((block) => ('text' in block ? block.text : '')).join('')
    expect(text).toContain(
      `your final message and \`orca bot reply\` (with any files) go to ${place}`
    )

    const ends = await endTurn(link, body)
    expect(ends).toHaveLength(1)
    expect(ends[0]).toMatchObject({ origin: 'delivery', lastAssistantMessage: FINAL })
  }
)

it.each([
  // Started from an Orca-only chat: no conversation asked for it.
  ['an Orca-started worker', 'term_coordinator', undefined],
  // Another coordinator started it: the Run's coordinator can't prove the worker is its own.
  ["another coordinator's worker", 'term_other', 'connector' as const]
])("keeps the bot's final words in Orca after %s errors", async (_, creator, turnSource) => {
  const mail = await workerErrorMail(creator, turnSource)
  for (const link of [THREAD, DM]) {
    const body = mail(link)
    const text = body.blocks.map((block) => ('text' in block ? block.text : '')).join('')
    expect(text).toContain('so your final message stays in Orca')
    const ends = await endTurn(link, body)
    expect(ends.some((end) => end.lastAssistantMessage !== undefined)).toBe(false)
  }
})
