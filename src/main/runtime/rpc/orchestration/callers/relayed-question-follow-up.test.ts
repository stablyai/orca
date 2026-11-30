import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { makeTestBot } from '../../../../bots/bot.test-fixture'
import { sessionsOf } from '../../methods/orchestration/messaging/bot-recipient.test-fixture'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import {
  sessionMailTaker,
  mailTakerKey,
  stampQuestionTakes
} from '../../../orchestration/db/messages/mail-taker'
import {
  awaitingQuestions,
  linkedDispatches,
  reconcileQuestions,
  type QuestionPartyFacts
} from '../../../orchestration/mailbox/questions/question-reconcile'
import { tellSender } from '../../methods/orchestration/messaging/bot-request-sender-notice'
import { handOverCoordinatorChatRuns } from '../../../orchestration/db/runs/run-coordinator-handover'
import { retireCoordinatorChatRuns } from '../../../orchestration/db/runs/retired-coordinator-runs'
import { storePeerReply } from '../../../orchestration/federation/peer-mail/peer-reply-store'
import { recordPeerQuestionOut } from '../../../orchestration/federation/peer-mail/peer-questions-out'
import {
  ADDRESS_X,
  createSessionCallerHarness,
  idOf,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  SESSION_Y,
  sessionRecord,
  type SessionCallerHarness,
  WORKSPACE_X
} from './session.test-fixture'

const hostRef = vi.hoisted((): { current: object | null } => ({ current: null }))
vi.mock(
  '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)
vi.mock(
  '../../../../bots/bot-session-tabs',
  async () =>
    (await import('../../methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botSessionTabsMock
)
vi.mock(
  '../../../../bots/bot-chat-session',
  async () =>
    (await import('../../methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botChatSessionMock
)
vi.mock(
  '../../../../bots/bot-chat-mail-hold',
  async () =>
    (await import('../../methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botChatMailHoldMock
)
vi.mock(
  '../../../../bots/bot-chat-status-line',
  async () =>
    (await import('../../methods/orchestration/messaging/bot-recipient.test-fixture'))
      .botChatStatusLineMock
)

const THREAD_CHAT = testOrcaSessionId('3c5f8a92-1a4b-4c6d-9e8f-1234567890ab')
const THREAD_ADDRESS = formatOrcaSessionAddress(THREAD_CHAT)
const OTHER_CHAT = testOrcaSessionId('4d6a9b03-2b5c-4d7e-af90-2345678901bc')
const OTHER_ADDRESS = formatOrcaSessionAddress(OTHER_CHAT)
const WORKER_PANE = mintStructuredWorkerPaneKey(SESSION_Y)
const WORKER_INCARNATION = structuredWorkerProcessIncarnation(SESSION_Y)
const HOST_SCOPE = JSON.stringify({ kind: 'local', hostId: 'local' })

const git = {
  path: '/work/tree-x',
  head: 'abc',
  branch: 'main',
  isBare: false,
  isMainWorktree: false
}
const worktree = {
  ...git,
  git,
  id: WORKSPACE_X,
  repoId: 'repo_1',
  parentWorktreeId: null,
  childWorktreeIds: [],
  lineage: null,
  displayName: 'Worker workspace',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

describe('relayed question links on settled local worker follow-ups', () => {
  let h: SessionCallerHarness
  let runId: string
  let workerHandle: string
  let settled: { id: string; task_id: string }
  let visible: Set<string>
  const savedDocsSessions = sessionsOf.docs

  beforeEach(async () => {
    visible = new Set([SESSION_X, THREAD_CHAT, OTHER_CHAT])
    h = createSessionCallerHarness(hostRef, () => ({
      present: true,
      sessionIds: [...visible]
    }))
    h.records.set(THREAD_CHAT, sessionRecord(THREAD_CHAT))
    h.records.set(OTHER_CHAT, sessionRecord(OTHER_CHAT))
    h.records.set(
      SESSION_Y,
      sessionRecord(SESSION_Y, {
        lease: { claimStatus: 'released', ownerProcess: null, reservedSpawnToken: null }
      })
    )
    sessionsOf.docs = [SESSION_X, THREAD_CHAT, OTHER_CHAT]
    vi.spyOn(h.runtime.bots, 'list').mockReturnValue([
      makeTestBot({ id: 'docs', name: 'Perf', chatSessionId: SESSION_X })
    ])
    vi.spyOn(h.runtime.bots, 'enabled').mockReturnValue(true)
    vi.spyOn(h.runtime, 'notifyMessageArrived').mockImplementation(() => {})
    const surfaces: Pick<
      StructuredAgentSessionHost,
      'isSessionTabVisible' | 'revealSession' | 'send'
    > = {
      isSessionTabVisible: (sessionId) => visible.has(sessionId),
      revealSession: async (sessionId) => ({
        sessionId,
        workspaceId: WORKSPACE_X,
        agent: 'claude',
        readable: true
      }),
      send: async (_caller, request) => ({
        ok: true,
        replayed: false,
        fence: 7,
        cursor: { epoch: 'test', sequence: 1 },
        value: {
          clientMessageId: request.envelope.clientOperationId,
          queued: { messageId: request.envelope.clientOperationId, position: 1, state: 'waiting' }
        }
      })
    }
    Object.assign(hostRef.current!, { captureAgentStartDestination: () => null }, surfaces)
    vi.spyOn(h.runtime, 'showManagedTerminalWorkspace').mockResolvedValue(worktree)
    vi.spyOn(h.runtime, 'validateOrchestrationAgentLauncher').mockReturnValue()
    vi.spyOn(h.runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
      supported: true
    })
    vi.spyOn(h.runtime, 'publishStructuredAgentSessionTab').mockImplementation(async (input) => {
      visible.add(input.sessionId)
    })

    runId = idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { from: ADDRESS_X, objective: 'Home run' },
            { sessionId: SESSION_X }
          )
        )
      ).run
    )
    workerHandle = mintStructuredWorkerHandle()
    const { dispatch } = h.db.createStartingWorkerDispatch({
      taskSpec: 'Earlier worker task',
      taskRunId: runId,
      creator: { kind: 'session', orcaSessionId: SESSION_X },
      maxDepth: 3,
      startOptions: { agent: 'claude' },
      runtimeEpoch: h.runtime.getRuntimeId()
    })
    h.db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: workerHandle,
      paneKey: WORKER_PANE,
      processIncarnation: WORKER_INCARNATION,
      hostScope: HOST_SCOPE,
      worktreeId: WORKSPACE_X,
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    h.db.failWorkerStart(dispatch.id, 'dispatch_input', 'Prior attempt ended')
    settled = dispatch
  })

  afterEach(async () => {
    await Promise.resolve()
    h.close()
    sessionsOf.docs = savedDocsSessions
    vi.restoreAllMocks()
  })

  async function askHome(
    subject = 'Ask Fable',
    fromSession = THREAD_CHAT,
    type: 'question' | 'status' = 'question'
  ): Promise<string> {
    const res = resultOf(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: formatOrcaSessionAddress(fromSession),
            to: 'bot:Perf',
            chat: SESSION_X,
            type,
            subject,
            body: `Please ask the settled worker: ${subject}`
          },
          { sessionId: fromSession }
        )
      )
    )
    const msgId = idOf(res.message)
    if (type === 'question') {
      stampQuestionTakes(h.db, [msgId], sessionMailTaker(SESSION_X))
    }
    return msgId
  }

  function sendFollowUp(extra: Record<string, unknown> = {}) {
    return h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          from: ADDRESS_X,
          to: `dispatch:${settled.id}`,
          subject: 'Relay question to worker',
          body: 'Answer the relayed question',
          ...extra
        },
        { sessionId: SESSION_X }
      )
    )
  }

  function idleFacts(runningParties = new Set<string>()): QuestionPartyFacts {
    return {
      running: (party) => runningParties.has(party),
      mailboxes: () => [],
      handingOver: () => false,
      dispatchParty: (dispatchId) => {
        const d = h.db.getDispatchContextById(dispatchId)
        return d?.assignee_orca_session_id
          ? mailTakerKey(sessionMailTaker(d.assignee_orca_session_id))
          : null
      }
    }
  }

  function runReconcile(runningParties = new Set<string>()) {
    const homeTaker = mailTakerKey(sessionMailTaker(SESSION_X))
    return reconcileQuestions(
      h.db,
      idleFacts(runningParties),
      (notice) => {
        const req = h.db.getMessageById(notice.messageId)
        if (!req) {
          return 'told'
        }
        return tellSender(h.runtime, h.db, req, 'unanswered', 'ended') ? 'told' : 'unverified'
      },
      homeTaker
    )
  }

  it('links --for on a settled local follow-up, holds the question while running, wakes Home on worker_done, and delivers Home reply to the asker', async () => {
    const q1 = await askHome('Need Fable measurement')
    const receipt = resultOf(await sendFollowUp({ forQuestion: q1 }))
    const followUpId = String(receipt.dispatchId)
    const followUpTaskId = String(receipt.taskId)

    expect(receipt).toMatchObject({
      delivery: 'reopened',
      followUpOf: settled.id,
      forQuestion: { question: q1, linked: true }
    })
    expect(h.db.getDispatchContextById(followUpId)?.for_message_id).toBe(q1)
    expect(linkedDispatches(h.db, q1)).toEqual([followUpId])

    // Home ends its turn while the linked follow-up runs: question stays held, zero notices.
    const homeTaker = mailTakerKey(sessionMailTaker(SESSION_X))
    const workerParty = mailTakerKey(sessionMailTaker(SESSION_Y))
    expect(runReconcile(new Set([workerParty]))).toEqual([])
    expect(awaitingQuestions(h.db, homeTaker).map((q) => q.messageId)).toContain(q1)
    expect(h.db.getAllMessagesForHandle(THREAD_ADDRESS)).toEqual([])

    // Worker finishes: worker_done wakes Home's Run mailbox, NOT the thread chat.
    const doneRes = resultOf(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: workerHandle,
            type: 'worker_done',
            subject: 'Measured answer',
            body: 'Replay is lossy under load.',
            payload: JSON.stringify({
              taskId: followUpTaskId,
              dispatchId: followUpId,
              outcome: 'succeeded'
            })
          },
          { sessionId: SESSION_Y }
        )
      )
    )
    expect(doneRes).toMatchObject({ message: { to_handle: `run:${runId}` } })
    expect(h.db.getAllMessagesForHandle(THREAD_ADDRESS)).toEqual([])

    // Home explicitly replies: wakes the asking thread chat and clears awaiting.
    const replyRes = resultOf(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.reply',
          { from: ADDRESS_X, id: q1, body: 'Update: replay is lossy under load.' },
          { sessionId: SESSION_X }
        )
      )
    )
    expect(replyRes).toMatchObject({ message: { to_handle: THREAD_ADDRESS } })
    expect(awaitingQuestions(h.db, homeTaker).map((q) => q.messageId)).not.toContain(q1)
  })

  it('sends exactly one unanswered notice if Home ends without replying after the linked follow-up finishes', async () => {
    const q1 = await askHome('Will Home forget to reply?')
    const receipt = resultOf(await sendFollowUp({ forQuestion: q1 }))
    const followUpId = String(receipt.dispatchId)
    const followUpTaskId = String(receipt.taskId)

    // Still held while worker runs.
    const homeTaker = mailTakerKey(sessionMailTaker(SESSION_X))
    const workerParty = mailTakerKey(sessionMailTaker(SESSION_Y))
    expect(runReconcile(new Set([workerParty]))).toEqual([])

    // Worker completes; Home ends without replying.
    h.db.settleWorkerReport({
      taskId: followUpTaskId,
      dispatchId: followUpId,
      outcome: 'succeeded',
      result: 'Done'
    })
    expect(runReconcile()).toHaveLength(1)
    expect(runReconcile()).toEqual([])
    expect(h.db.getAllMessagesForHandle(THREAD_ADDRESS)).toHaveLength(1)
    expect(awaitingQuestions(h.db, homeTaker).map((q) => q.messageId)).not.toContain(q1)
  })

  it('never auto-links without --for and returns openQuestionReminder on the receipt', async () => {
    const q1 = await askHome('Open question not passed via --for')
    const receipt = resultOf(await sendFollowUp())
    const followUpId = String(receipt.dispatchId)

    expect(h.db.getDispatchContextById(followUpId)?.for_message_id).toBeNull()
    expect(receipt.forQuestion).toBeUndefined()
    expect(receipt.openQuestion).toContain(q1)
    expect(receipt.openQuestion).toContain(`--for ${q1}`)
  })

  it('isolates wrong questions and holds only the explicitly named question', async () => {
    const q1 = await askHome('First question')
    const q2 = await askHome('Second question')
    const otherMsg = h.db.insertMessage({
      from: THREAD_ADDRESS,
      to: OTHER_ADDRESS,
      type: 'question',
      subject: 'Someone else',
      body: 'Not sent to Home'
    })

    // Wrong question (not sent to Home): starts unlinked with forQuestion.linked = false.
    const unlinked = resultOf(await sendFollowUp({ forQuestion: otherMsg.id }))
    expect(unlinked).toMatchObject({
      forQuestion: { question: otherMsg.id, linked: false }
    })
    const firstFollowUp = String(unlinked.dispatchId)
    expect(h.db.getDispatchContextById(firstFollowUp)?.for_message_id).toBeNull()

    // Settle the worker, then link ONLY q1: q2 is NOT held by the follow-up.
    h.db.settleWorkerReport({
      taskId: String(unlinked.taskId),
      dispatchId: firstFollowUp,
      outcome: 'succeeded',
      result: 'Done'
    })
    visible.delete(SESSION_Y)
    const linked = resultOf(await sendFollowUp({ forQuestion: q1 }))
    const secondFollowUp = String(linked.dispatchId)
    expect(h.db.getDispatchContextById(secondFollowUp)?.for_message_id).toBe(q1)
    expect(linkedDispatches(h.db, q1)).toEqual([secondFollowUp])
    expect(linkedDispatches(h.db, q2)).toEqual([])
  })

  it('refuses --for on non-follow-up sends before applying effects', async () => {
    const q1 = await askHome('Non-follow-up check')
    const toBot = await h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          from: ADDRESS_X,
          to: 'bot:Perf',
          chat: THREAD_CHAT,
          subject: 'Wrong target',
          body: 'Should refuse',
          forQuestion: q1
        },
        { sessionId: SESSION_X }
      )
    )
    expect(toBot).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining('Nothing was sent.') }
    })
    expect(h.db.getAllMessagesForHandle(THREAD_ADDRESS)).toEqual([])
  })

  it('retains the winner question link across concurrent follow-up claims and refuses a racing --for', async () => {
    const q1 = await askHome('Winning question')
    const q2 = await askHome('Competing question')
    const entered = Promise.withResolvers<void>()
    const workspace = Promise.withResolvers<typeof worktree>()
    vi.mocked(h.runtime.showManagedTerminalWorkspace)
      .mockResolvedValueOnce(worktree)
      .mockImplementationOnce(() => {
        entered.resolve()
        return workspace.promise
      })

    // Racing send WITH --for q2 pauses while winner WITH --for q1 claims the follow-up.
    const competingWithFor = sendFollowUp({ body: 'Competing q2', forQuestion: q2 })
    await entered.promise
    const winner = resultOf(await sendFollowUp({ body: 'Winner q1', forQuestion: q1 }))
    const winnerId = String(winner.dispatchId)
    workspace.resolve(worktree)

    const refused = await competingWithFor
    expect(refused).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining('Nothing was sent.') }
    })
    expect(h.db.getDispatchContextById(winnerId)?.for_message_id).toBe(q1)

    // A later unlinked send steers the live follow-up without disturbing its question link.
    const steered = resultOf(await sendFollowUp({ body: 'Extra steering note' }))
    expect(steered).toMatchObject({
      message: { to_handle: `dispatch:${winnerId}`, body: 'Extra steering note' }
    })
    expect(h.db.getDispatchContextById(winnerId)?.for_message_id).toBe(q1)

    // Sending --for to a currently working follow-up is also refused without sending mail.
    const toWorking = await sendFollowUp({ body: 'Working target', forQuestion: q2 })
    expect(toWorking).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining('Nothing was sent.') }
    })
    expect(h.db.getDispatchContextById(winnerId)?.for_message_id).toBe(q1)
  })

  it('refuses reply to a deleted asker with no Run and sends no unanswered notice', async () => {
    const q1 = await askHome('Question from incident-shaped asker')
    visible.delete(THREAD_CHAT)
    h.records.delete(THREAD_CHAT)

    const reply = await h.dispatch(
      orchestrationRequest(
        'orchestration.reply',
        { from: ADDRESS_X, id: q1, body: 'Answer after delete' },
        { sessionId: SESSION_X }
      )
    )
    expect(reply).toMatchObject({
      ok: false,
      error: { code: 'session_caller_unknown', data: { effectsApplied: false } }
    })
    expect(runReconcile()).toHaveLength(1)
    expect(h.db.getAllMessagesForHandle(THREAD_ADDRESS)).toEqual([])
  })

  it('refuses reply to a deleted asker that previously coordinated a retired Run instead of parking it', async () => {
    const oldRun = idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { from: THREAD_ADDRESS, objective: 'Old thread run' },
            { sessionId: THREAD_CHAT }
          )
        )
      ).run
    )
    const q1 = await askHome('Question before delete')

    // Simulate chat deletion: forget session record and retire its Runs (leaving run_coordinator_handles).
    visible.delete(THREAD_CHAT)
    h.records.delete(THREAD_CHAT)
    retireCoordinatorChatRuns(h.db, THREAD_CHAT)

    const reply = await h.dispatch(
      orchestrationRequest(
        'orchestration.reply',
        { from: ADDRESS_X, id: q1, body: 'Answer after delete' },
        { sessionId: SESSION_X }
      )
    )
    expect(reply).toMatchObject({
      ok: false,
      error: { code: 'session_caller_unknown', data: { effectsApplied: false } }
    })
    expect(h.db.getAllMessagesForHandle(`run:${oldRun}`)).toEqual([])
    expect(runReconcile()).toHaveLength(1)
    expect(h.db.getAllMessagesForHandle(`run:${oldRun}`)).toEqual([])
    expect(h.db.getAllMessagesForHandle(THREAD_ADDRESS)).toEqual([])
  })

  it('refuses reply to a closed asker whose former Run was handed over to Home instead of misrouting back to Home', async () => {
    const oldRun = idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { from: THREAD_ADDRESS, objective: 'Handed over run' },
            { sessionId: THREAD_CHAT }
          )
        )
      ).run
    )
    const q1 = await askHome('Question before close and handover')

    // Close thread chat and hand its Run over to Home.
    visible.delete(THREAD_CHAT)
    h.records.set(
      THREAD_CHAT,
      sessionRecord(THREAD_CHAT, {
        lease: { claimStatus: 'released', ownerProcess: null, reservedSpawnToken: null }
      })
    )
    expect(handOverCoordinatorChatRuns(h.db, THREAD_CHAT, SESSION_X)).toBe(true)

    const reply = await h.dispatch(
      orchestrationRequest(
        'orchestration.reply',
        { from: ADDRESS_X, id: q1, body: 'Answer after close' },
        { sessionId: SESSION_X }
      )
    )
    expect(reply).toMatchObject({
      ok: false,
      error: { code: 'session_caller_not_live', data: { effectsApplied: false } }
    })
    expect(h.db.getAllMessagesForHandle(`run:${oldRun}`)).toEqual([])
    expect(runReconcile()).toHaveLength(1)
    expect(h.db.getAllMessagesForHandle(`run:${oldRun}`)).toEqual([])
  })

  it('refuses reply to a closed asker that still coordinates a Run instead of parking it', async () => {
    const boundRun = idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { from: THREAD_ADDRESS, objective: 'Still bound run' },
            { sessionId: THREAD_CHAT }
          )
        )
      ).run
    )
    const q1 = await askHome('Question before close without handover')

    visible.delete(THREAD_CHAT)
    h.records.set(
      THREAD_CHAT,
      sessionRecord(THREAD_CHAT, {
        lease: { claimStatus: 'released', ownerProcess: null, reservedSpawnToken: null }
      })
    )

    const reply = await h.dispatch(
      orchestrationRequest(
        'orchestration.reply',
        { from: ADDRESS_X, id: q1, body: 'Answer after close' },
        { sessionId: SESSION_X }
      )
    )
    expect(reply).toMatchObject({
      ok: false,
      error: { code: 'session_caller_not_live', data: { effectsApplied: false } }
    })
    expect(h.db.getAllMessagesForHandle(`run:${boundRun}`)).toEqual([])
    expect(runReconcile()).toHaveLength(1)
    expect(h.db.getAllMessagesForHandle(`run:${boundRun}`)).toEqual([])
  })

  it('delivers unanswered notice when the receiving bot chat has no bound Run', async () => {
    // Unbind Home's Run so the bot request lands directly on ADDRESS_X (orca_session_id:...).
    retireCoordinatorChatRuns(h.db, SESSION_X)
    const q1 = await askHome('Question to Run-less bot chat')
    expect(h.db.getMessageById(q1)?.to_handle).toBe(ADDRESS_X)

    expect(runReconcile()).toHaveLength(1)
    expect(h.db.getAllMessagesForHandle(THREAD_ADDRESS)).toHaveLength(1)
  })

  it('keeps existing paired reply routing for a deleted asker (handed-over Run reaches new coordinator; no Run stays on original handle)', async () => {
    const oldRun = idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { from: THREAD_ADDRESS, objective: 'Paired asker old run' },
            { sessionId: THREAD_CHAT }
          )
        )
      ).run
    )
    const conversation = h.db.openHomePeerMailConversation({
      environmentId: 'env_peer',
      peerFingerprint: 'fp-peer',
      localParty: THREAD_ADDRESS,
      localPaneKey: null
    })
    recordPeerQuestionOut(h.db, {
      messageId: 'msg_peer_q1',
      conversationId: conversation.conversation_id,
      environmentId: 'env_peer',
      peerFingerprint: 'fp-peer',
      asker: THREAD_ADDRESS
    })

    // Hand over oldRun to Home and delete the asking chat: existing paired import routes to run:oldRun.
    expect(handOverCoordinatorChatRuns(h.db, THREAD_CHAT, SESSION_X)).toBe(true)
    visible.delete(THREAD_CHAT)
    h.records.delete(THREAD_CHAT)

    const stored = storePeerReply(h.runtime, h.db, conversation, 'msg_peer_reply1', {
      senderLabel: 'Remote Home',
      fromAddress: 'orca_session_id:remote',
      subject: 'Re: Question',
      body: 'Remote answer',
      threadId: null,
      replyTo: 'msg_peer_q1'
    })
    expect(stored?.to_handle).toBe(`run:${oldRun}`)
  })
})
