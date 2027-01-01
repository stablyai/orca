import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  createOrcaSessionId,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { createCrewRecipientInputs } from '../../../../orchestration/crew/crew-recipient-inputs'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { storePeerReply } from '../../../../orchestration/federation/peer-mail/peer-reply-store'
import { retireCoordinatorChatRuns } from '../../../../orchestration/db/runs/retired-coordinator-runs'
import { botChat } from '../federation/sending-bot-turn.test-fixture'
import { chatMoveMailCheck } from '../../chat-move-check'
import { tellSender } from './bot-request-sender-notice'
import { resolveBareOrchestrationRecipient } from './recipient-routing'

const BEFORE_CLEAR = createOrcaSessionId(() => '66666666-6666-4666-8666-666666666666')
const MOVED = createOrcaSessionId(() => '55555555-5555-4555-8555-555555555555')
const CLOSED = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const OPEN = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
const ALSO_CLOSED = createOrcaSessionId(() => '33333333-3333-4333-8333-333333333333')
const BACKGROUND = createOrcaSessionId(() => '44444444-4444-4444-8444-444444444444')

let db: OrchestrationDb

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  const records = new Map<string, AgentSessionConversationView>(
    [CLOSED, OPEN, ALSO_CLOSED, BACKGROUND].map((id) => [id, botChat('Docs', id).record])
  )
  records.set(BEFORE_CLEAR, {
    ...botChat('Docs', BEFORE_CLEAR).record,
    conversationCommand: {
      command: 'clear',
      phase: 'committed',
      state: 'completed',
      replacementSessionId: MOVED,
      operationId: 'clear',
      callerKey: 'person'
    }
  })
  records.set(MOVED, {
    ...botChat('Docs', MOVED).record,
    chatMove: {
      state: 'moved',
      label: 'studio-server',
      workspaceId: 'repo::/work',
      installationId: 'studio',
      sessionId: 'arrived'
    }
  })
  const store = {
    getConversation: (id: string) => records.get(id) ?? null,
    listConversations: () => [...records.values()],
    getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [OPEN] }),
    isSessionTabRetired: (id: string) => id !== OPEN,
    isSessionInBackground: (id: string) => id === BACKGROUND
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recipient routing reads only the host's record store.
  setStructuredAgentSessionHost({ deps: { store } } as unknown as StructuredAgentSessionHost)
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  db.close()
})

function runOf(chat: OrcaSessionId): string {
  return db.runs.createRun({
    objective: 'work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: chat
  }).id
}

function handOver(runId: string, to: { chat: OrcaSessionId } | { pane: string }): void {
  db.runBindings.bindRun({
    runId,
    coordinatorHandle: 'pane' in to ? 'term_next' : null,
    coordinatorPaneKey: 'pane' in to ? to.pane : null,
    coordinatorOrcaSessionId: 'chat' in to ? to.chat : null
  })
}

/** Where mail to the chat goes; the crew list must offer it exactly when a send would take it. */
function route(chat: OrcaSessionId, senderRunId?: string): string {
  const sent = resolveBareOrchestrationRecipient({
    runtime: new OrcaRuntimeService(null),
    db,
    handle: `orca_session_id:${chat}`,
    senderRunId
  })
  const crew = createCrewRecipientInputs(
    db,
    readAgentSessionRecordStore(),
    (id) => id,
    () => null
  )
  crew.prepare([chat])
  const offered = crew.finish([chat], senderRunId, { livePane: () => null, process: () => null })
  expect(offered(chat)).toBe(sent.ok)
  return sent.ok ? sent.to : sent.code
}

it('sees mail delivered to a Run while its coordinator is locking', () => {
  const run = runOf(OPEN)
  const hasUnreadMail = chatMoveMailCheck(db, OPEN)
  expect(hasUnreadMail()).toBe(false)
  const to = route(OPEN)
  expect(to).toBe(`run:${run}`)
  db.messages.insertMessage({ from: 'term_sender', to, subject: 'during lock', body: 'wait' })
  expect(hasUnreadMail()).toBe(true)
})

it('refuses a moved mailbox before a sender can strand mail there', () => {
  expect(route(MOVED)).toBe('session_caller_host_boundary')
  const run = runOf(BEFORE_CLEAR)
  expect(route(BEFORE_CLEAR, run)).toBe('session_caller_host_boundary')
  retireCoordinatorChatRuns(db, BEFORE_CLEAR)
  expect(route(BEFORE_CLEAR, run)).toBe('session_caller_host_boundary')
  const handle = `orca_session_id:${BEFORE_CLEAR}`
  expect(
    resolveBareOrchestrationRecipient({ runtime: new OrcaRuntimeService(null), db, handle })
  ).toMatchObject({
    ok: false,
    code: 'session_caller_host_boundary',
    message: 'This chat continues on studio-server. No message was sent.'
  })
  handOver(run, { chat: OPEN })
  expect(route(BEFORE_CLEAR, run)).toBe(`run:${run}`)
})

it('refuses mail to a closed chat unless the Run it is about still has a reader', () => {
  const run = runOf(CLOSED)
  expect(route(CLOSED, run)).toBe('session_caller_not_live')

  retireCoordinatorChatRuns(db, CLOSED)
  expect(route(CLOSED, run)).toBe('session_caller_not_live')

  handOver(run, { chat: ALSO_CLOSED })
  expect(route(CLOSED, run)).toBe('session_caller_not_live')

  handOver(run, { chat: OPEN })
  expect(route(CLOSED, run)).toBe(`run:${run}`)

  handOver(run, { pane: 'tab-1:pane-1' })
  expect(route(CLOSED, run)).toBe(`run:${run}`)

  const unread = runOf(CLOSED)
  retireCoordinatorChatRuns(db, CLOSED)
  expect(route(CLOSED, run)).toBe(`run:${run}`)
  expect(route(CLOSED, unread)).toBe('session_caller_not_live')
  expect(route(CLOSED)).toBe('session_caller_not_live')
})

it.each([OPEN, BACKGROUND])('keeps mail to an open chat in the Run it leads', (chat) => {
  const run = runOf(chat)
  expect(route(chat)).toBe(`run:${run}`)
})

it("keeps a closed chat's reply and notice in its Run for the next coordinator", () => {
  const runtime = new OrcaRuntimeService(null)
  const run = runOf(CLOSED)
  const conversation = db.peerMail.openHomePeerMailConversation({
    environmentId: 'env_s',
    peerFingerprint: 'fingerprint_s',
    localParty: `orca_session_id:${CLOSED}`,
    localPaneKey: null
  })
  storePeerReply(runtime, db, conversation, 'msg_reply', {
    senderLabel: 'Ranger',
    fromAddress: 'term_ranger',
    subject: 'Re: Status check',
    body: 'Done.',
    threadId: null
  })
  const admitted = db.botRequests.admitBotRequest({
    rootKey: 'ask',
    fromBotId: 'asker',
    toBotId: 'docs',
    purpose: 'question',
    depth: 1,
    record: JSON.stringify({ purpose: 'question', toBotName: 'Docs', askers: [] }),
    message: { id: 'msg_ask', from: `orca_session_id:${CLOSED}`, to: 'bot:docs', subject: 'Ready?' }
  })
  if (admitted.kind !== 'sent') {
    throw new Error('The question was not admitted')
  }
  tellSender(runtime, db, admitted.message, 'unanswered', 'ended')

  handOver(run, { chat: OPEN })
  expect(db.inbox.getUnreadMessages(`run:${run}`).map((mail) => mail.subject)).toEqual([
    'Re: Status check',
    'Re: Ready?'
  ])
})
