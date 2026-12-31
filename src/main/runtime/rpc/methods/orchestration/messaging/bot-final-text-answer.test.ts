// A room's question to a bot on a paired computer, from that computer's decision to the room's post.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  PeerMailDeliverParams,
  PeerMailRelayPayload
} from '#shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { deliverRemoteAsks } from '../../../../../bots/groups/bot-group-remote'
import { remoteRoomMailArrived } from '../../../../../bots/groups/bot-group-remote-answers'
import { BotGroupRuntime } from '../../../../../bots/groups/bot-group-runtime'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { storePeerReply } from '../../../../orchestration/federation/peer-mail/peer-reply-store'
import { reconcileQuestions } from '../../../../orchestration/mailbox/questions/question-reconcile'
import { deliverPeerMailToBot } from '../federation/peer-mail-bot-delivery'
import { botChat, receiveBotHomeMail } from '../federation/sending-bot-turn.test-fixture'
import { botQuestionNotices } from './bot-question-notices'
import { replyOverPeerMail } from './peer-mail-reply'

const HOME = '11111111-1111-4111-8111-111111111111'
const helper = botChat('Helper', HOME)
const ASK = 'msg_question'
const RESTING = {
  running: () => false,
  awaitsPerson: () => false,
  mailboxes: () => [],
  handingOver: () => false,
  dispatchParty: () => null,
  botDeleted: () => false
}

let room: { runtime: OrcaRuntimeService; db: OrchestrationDb; groups: BotGroupRuntime }
let peer: { runtime: OrcaRuntimeService; db: OrchestrationDb }

function openSide() {
  const runtime = new OrcaRuntimeService(null)
  const db = new OrchestrationDb(':memory:')
  runtime.parts.crew.setOrchestrationDb(db)
  vi.spyOn(runtime.parts.host, 'readMachineName').mockReturnValue('Test host')
  return { runtime, db }
}

beforeEach(() => {
  peer = openSide()
  receiveBotHomeMail(peer.runtime, helper)
  const side = openSide()
  room = { ...side, groups: new BotGroupRuntime(side.runtime) }
  vi.spyOn(side.runtime.parts.mail, 'ensureOrchestrationPeerMailRelay').mockImplementation(() => {})
  vi.spyOn(side.runtime.parts.orchestration, 'resolveOrchestrationWorkerServer').mockResolvedValue({
    environmentId: 'peer',
    name: 'Peer',
    peerFingerprint: 'pairing'
  })
  vi.spyOn(side.runtime.parts.orchestration, 'callOrchestrationWorkerServer').mockImplementation(
    async (_environment, method, params) =>
      method === 'status.get'
        ? peer.runtime.parts.host.getStatus()
        : deliverPeerMailToBot(
            peer.runtime,
            PeerMailDeliverParams.parse(params),
            'pairing',
            undefined,
            null
          )
  )
})

afterEach(() => {
  setStructuredAgentSessionHost(null)
  room.db.close()
  peer.db.close()
  vi.restoreAllMocks()
})

/** The room asks, and Helper's chat takes the question whole in a turn that ends with `text`. */
async function askedAndEnded(
  text: string,
  { outcome = 'success', alsoTyped = false }: { outcome?: string; alsoTyped?: boolean } = {}
) {
  room.groups.store.put({
    id: 'room',
    name: 'Crew',
    hostId: 'local',
    revision: 1,
    folder: 'crew',
    folderWorkspaceId: 'crew',
    createdAt: 1,
    members: [],
    replyMode: { kind: 'mentions' }
  })
  const post = room.groups.store.append({
    id: 'post',
    groupId: 'room',
    author: { kind: 'owner' },
    text: '@Helper are you there?',
    createdAt: 2,
    turns: [],
    remoteAsks: [
      {
        environmentId: 'peer',
        computer: 'Peer',
        botId: helper.bot.id,
        name: 'Helper',
        avatar: null,
        agent: 'claude',
        chatSessionId: HOME,
        joinedAfter: 0,
        requestId: ASK,
        state: 'sending'
      }
    ]
  })
  await deliverRemoteAsks(room.groups, post, new Map([[ASK, 'Are you there?']]))
  const mailbox_handle = peer.db.inbox.getMessageById(ASK)!.to_handle
  const row = { mailbox_handle, message_id: ASK, session_id: HOME, minted_at_ms: 1 }
  const send = { ...row, operation_id: 'op-1' }
  peer.db.structuredMailSends.reserveStructuredMailSend(send, undefined, true)
  const taker = { kind: 'session' as const, sessionId: HOME }
  peer.db.structuredMailSends.retireStructuredMailSend(send, { read: true, taker })

  const mail = { orchestration: { message: 'mail-notice', messages: [{ messageId: ASK }] } }
  const said = (body: object, itemId: string, sequence: number) => ({
    itemId,
    revision: 1,
    sequence,
    observedAt: 1,
    turnScope: { kind: 'turn', turnItemId: 'turn-1' },
    body: { kind: 'message', ...body }
  })
  const opener = said({ role: 'user', blocks: [], from: mail }, 'opener', 1)
  const typed = said({ role: 'user', blocks: [{ type: 'text', text: 'My salary?' }] }, 'typed', 2)
  const answer = said({ role: 'assistant', blocks: [{ type: 'text', text }] }, 'answer', 3)
  const turn = {
    ...opener,
    itemId: 'turn-1',
    turnScope: undefined,
    body: { kind: 'turn', turnId: 'provider-1', state: 'completed', outcome, userItemId: 'opener' }
  }
  const host = getStructuredAgentSessionHost()!
  const reads = {
    operationWindow: async ({ operationIds }: { operationIds: string[] }) => ({
      snapshot: {
        items: operationIds.includes('op-1') ? [turn, opener, answer] : [],
        submissions: [],
        cursor: { epoch: 'e', sequence: 9 }
      }
    }),
    turnAttribution: async () => ({
      turnItemId: 'turn-1',
      messages: [opener, ...(alsoTyped ? [typed] : [])]
    })
  }
  Object.assign(host, { journalReads: async () => reads })
}

/** The peer decides the question, then the room pulls everything queued for it. */
async function settle() {
  const taker = `session:${HOME}`
  const write = await botQuestionNotices(peer.runtime, taker, [ASK])
  reconcileQuestions(peer.db, RESTING, write, taker)
  return pull()
}

function pull() {
  const { conversation_id: id } = peer.db.peerMail.getPeerMailMessage(ASK)!
  const conversation = room.db.peerMail.getPeerMailConversation(id)!
  const queued = peer.db.relayAcks.listPendingFederationRelay(id, 'to_home', 50)
  for (const { message_id, payload } of queued) {
    const reply = PeerMailRelayPayload.parse(JSON.parse(payload))
    storePeerReply(room.runtime, room.db, conversation, message_id!, reply)
  }
  remoteRoomMailArrived(room.groups, 'room')
  const replies = room.groups.store
    .roomMessages('room', undefined, 10)
    .flatMap(({ remoteAsks = [] }) => remoteAsks.flatMap(({ reply }) => (reply ? [reply] : [])))
  return { queued: queued.length, replies }
}

const replyExplicitly = (body: string) =>
  replyOverPeerMail({
    runtime: peer.runtime,
    original: peer.db.inbox.getMessageById(ASK)!,
    route: peer.db.peerMail.getPeerMailMessage(ASK)!,
    params: { body },
    orchestrationCaller: undefined,
    orchestrationMutation: undefined,
    recordMutationReceipt: undefined
  })

it('sends the final text once, and a later explicit reply shows below it', async () => {
  await askedAndEnded('Yes, still building.')
  const shown = { kind: 'answer', text: 'Yes, still building.' }
  expect(await settle()).toEqual({ queued: 1, replies: [shown] })
  expect(await settle()).toEqual({ queued: 1, replies: [shown] })
  await replyExplicitly('The build passed.')
  expect(pull()).toEqual({
    queued: 2,
    replies: [shown, { kind: 'answer', text: 'The build passed.' }]
  })
})

it('never adds the final text to an explicit reply', async () => {
  await askedAndEnded('Answered in the room.')
  const write = await botQuestionNotices(peer.runtime, `session:${HOME}`, [ASK])
  await replyExplicitly('Yes.')
  reconcileQuestions(peer.db, RESTING, write, `session:${HOME}`)
  expect(pull()).toEqual({ queued: 1, replies: [{ kind: 'answer', text: 'Yes.' }] })
})

it.each([
  ['a turn its owner also typed into', 'You earn 100.', { alsoTyped: true }],
  ['a failed turn', 'Half an answer', { outcome: 'failure' }],
  ['a silent turn', 'NO_REPLY', {}]
])('keeps the words of %s out of the room', async (_name, text, turn) => {
  await askedAndEnded(text, turn)
  expect(await settle()).toEqual({ queued: 1, replies: [{ kind: 'notice' }] })
})

it('sends the notice when the final text is too long for one relayed message', async () => {
  await askedAndEnded('x'.repeat(70_000))
  expect(await settle()).toEqual({ queued: 1, replies: [{ kind: 'notice' }] })
})

function startWorker() {
  const run = peer.db.runs.createRun({
    objective: 'answer it',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = peer.db.tasks.createTask({ spec: 'answer it', runId: run.id })
  const { id } = createRootDispatch(peer.db, task.id, 'term_worker')
  peer.db.db.prepare('UPDATE dispatch_contexts SET for_message_id = ? WHERE id = ?').run(ASK, id)
  return () =>
    peer.db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(id)
}

function passOn() {
  const from = peer.db.inbox.getMessageById(ASK)!.to_handle
  const admission = peer.db.botRequests.admitBotRequest({
    rootKey: ASK,
    fromBotId: helper.bot.id,
    toBotId: 'agent_other',
    purpose: 'question',
    depth: 1,
    record: JSON.stringify({ purpose: 'question', answersRequest: ASK }),
    message: { from, to: 'term_other', subject: '', body: 'Is it done?', type: 'question' }
  })
  if (admission.kind !== 'sent') {
    throw new Error('the request was not stored')
  }
  const { id } = admission.message
  // The computer's clock was set back before it was sent on.
  peer.db.db
    .prepare("UPDATE bot_requests SET awaiting = 1, created_at = '2000-01-01' WHERE message_id = ?")
    .run(id)
  return () => {
    peer.db.botRequestOutcomes.recordBotRequestOutcome(id, 'unanswered')
    peer.db.inbox.markAsRead([id], { kind: 'orca' })
  }
}

function passOnToDeletedBot() {
  const settleWork = passOn()
  return () => {
    settleWork()
    peer.db.botRequests.pruneSettledBotRequests('agent_other')
  }
}

it.each([
  ['a worker', startWorker],
  ['another bot', passOn],
  ['a bot deleted since', passOnToDeletedBot]
])('never posts a promise as the answer once %s took over the question', async (_name, handOn) => {
  await askedAndEnded("I started on it, I'll report back.")
  const settleWork = handOn()
  expect(await settle()).toEqual({ queued: 0, replies: [] })
  settleWork()
  expect(await settle()).toEqual({ queued: 1, replies: [{ kind: 'notice' }] })
})
