import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { createRootDispatch } from '../../../orchestration/db/root-dispatch-test-fixture'
import { structuredMailboxCustody } from '../../../orchestration/mailbox/routing/structured-session-mail-target'
import { QuestionReconciler } from '../../../orchestration/mailbox/questions/question-reconciler'
import type { QuestionPartyReads } from '../../../orchestration/mailbox/questions/question-party-facts'
import { botQuestionNotices } from '../../methods/orchestration/messaging/bot-question-notices'
import { routeRemoteOwnedCall } from '../../../orchestration/federation/remote-owned/remote-owned-route'
import { openRemoteRunLink } from '../../../orchestration/db/remote-owned/remote-run-links'
import { adoptRemoteAttempt } from '../../../orchestration/db/remote-owned/remote-placements'
import type { OrchestrationWorkerServer } from '../../../orchestration/federation/environment-transport'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { ORCHESTRATION_SEND_METHODS } from '../../methods/orchestration/messaging/send-methods'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../../../bots/bot.test-fixture'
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

const SESSION_W2 = testOrcaSessionId('9a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d')
const SESSION_ASKER = testOrcaSessionId('1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e')
const SESSION_OTHER = testOrcaSessionId('2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f')
const ADDRESS_ASKER = formatOrcaSessionAddress(SESSION_ASKER)
const ADDRESS_OTHER = formatOrcaSessionAddress(SESSION_OTHER)
const BOT_FOLDER_ID = 'bot-docs'
const BOT_HOME_WORKSPACE = folderWorkspaceKey(BOT_FOLDER_ID)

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

const hostScope = JSON.stringify({ kind: 'local', hostId: 'local' })

async function quiesce(reconciler: QuestionReconciler): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setImmediate(resolve))
    await reconciler.settled()
  }
}

describe('orchestration send --for <question>', () => {
  let h: SessionCallerHarness
  let runId: string
  let visible: Set<string>
  let runningChats: Set<string>
  let reconciler: QuestionReconciler
  let stopReconciler: () => void
  let workerIndex: number

  function setupWorker(
    sessionId: string,
    state: 'finished' | 'running'
  ): { dispatchId: string; taskId: string; handle: string; sessionId: string } {
    workerIndex += 1
    const handle = mintStructuredWorkerHandle()
    const paneKey = mintStructuredWorkerPaneKey(sessionId)
    const processIncarnation = structuredWorkerProcessIncarnation(sessionId)
    h.records.set(
      sessionId,
      sessionRecord(sessionId, {
        lease:
          state === 'finished'
            ? { claimStatus: 'released', ownerProcess: null, reservedSpawnToken: null }
            : {}
      })
    )
    const { dispatch, task } = h.db.createStartingWorkerDispatch({
      taskSpec: `Earlier work ${workerIndex}`,
      taskRunId: runId,
      creator: { kind: 'session', orcaSessionId: SESSION_X },
      maxDepth: 3,
      startOptions: { agent: 'claude' },
      runtimeEpoch: h.runtime.getRuntimeId()
    })
    h.db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey,
      processIncarnation,
      hostScope,
      worktreeId: WORKSPACE_X,
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    if (state === 'running') {
      h.db.db
        .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?')
        .run(sessionId, dispatch.id)
      h.db.markWorkerDispatchReady(dispatch.id)
      visible.add(sessionId)
      runningChats.add(sessionId)
    } else {
      h.db.markWorkerDispatchReady(dispatch.id)
      h.db.settleWorkerReport({
        taskId: task.id,
        dispatchId: dispatch.id,
        outcome: 'succeeded',
        result: 'Done earlier'
      })
    }
    return { dispatchId: dispatch.id, taskId: task.id, handle, sessionId }
  }

  function admitAndTakeQuestion(
    rootKey: string,
    takerSession: string = SESSION_X,
    toAddress: string = ADDRESS_X
  ): string {
    const admitted = h.db.admitBotRequest({
      rootKey,
      fromBotId: 'bot_asker',
      toBotId: 'bot_target',
      purpose: 'question',
      depth: 1,
      record: JSON.stringify({
        purpose: 'question',
        fromBotName: 'Ranger',
        toBotName: 'Docs',
        askers: [{ kind: 'owner' }],
        askedInConversation: 'slack-thread-1'
      }),
      message: {
        from: ADDRESS_ASKER,
        to: toAddress,
        subject: `Question ${rootKey}`,
        body: 'Can you check both repos?',
        type: 'question'
      }
    })
    if (admitted.kind !== 'sent') {
      throw new Error(`Expected question admission, got ${admitted.kind}`)
    }
    runningChats.add(takerSession)
    h.db.markAsRead([admitted.message.id], { kind: 'session', sessionId: takerSession })
    return admitted.message.id
  }

  function askerMail(questionId: string) {
    return h.db
      .getAllMessagesForHandle(ADDRESS_ASKER)
      .filter((mail) => mail.thread_id === questionId || mail.reply_to === questionId)
  }

  function unreadIds(handle: string): string[] {
    return h.db
      .getAllMessagesForHandle(handle)
      .filter((mail) => mail.read === 0)
      .map((mail) => mail.id)
  }

  async function sendToDispatch(
    dispatchId: string,
    opts: {
      subject: string
      body?: string
      forQuestion?: string
      from?: string
      sessionId?: string
    }
  ) {
    return resultOf(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: opts.from ?? ADDRESS_X,
            to: `dispatch:${dispatchId}`,
            subject: opts.subject,
            ...(opts.body ? { body: opts.body } : {}),
            ...(opts.forQuestion ? { forQuestion: opts.forQuestion } : {})
          },
          { sessionId: opts.sessionId ?? SESSION_X }
        )
      )
    )
  }

  async function reportDone(
    worker: { handle: string; sessionId: string },
    taskId: unknown,
    dispatchId: string,
    body: string
  ) {
    resultOf(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: worker.handle,
            type: 'worker_done',
            subject: 'Done',
            body,
            payload: JSON.stringify({ taskId, dispatchId, outcome: 'succeeded' })
          },
          { sessionId: worker.sessionId }
        )
      )
    )
    runningChats.delete(worker.sessionId)
    reconciler.chatObserved(worker.sessionId, false)
  }

  beforeEach(async () => {
    workerIndex = 0
    visible = new Set([SESSION_X, SESSION_ASKER, SESSION_OTHER])
    runningChats = new Set([SESSION_X])
    h = createSessionCallerHarness(hostRef, () => ({
      present: true,
      sessionIds: [...visible]
    }))
    h.records.set(
      SESSION_X,
      sessionRecord(SESSION_X, { location: { workspaceId: BOT_HOME_WORKSPACE } })
    )
    h.records.set(SESSION_ASKER, sessionRecord(SESSION_ASKER))
    h.records.set(SESSION_OTHER, sessionRecord(SESSION_OTHER))
    vi.spyOn(h.runtime.bots, 'list').mockReturnValue([
      makeTestBot({
        id: 'bot_target',
        name: 'Docs',
        folderWorkspaceId: BOT_FOLDER_ID,
        chatSessionId: SESSION_X
      })
    ])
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
      send: async (_caller, request) => {
        const { sessionId, clientOperationId } = request.envelope
        runningChats.add(sessionId)
        return {
          ok: true,
          replayed: false,
          fence: 7,
          cursor: { epoch: 'test', sequence: 1 },
          value: {
            clientMessageId: clientOperationId,
            submission: {
              clientMessageId: clientOperationId,
              fence: 7,
              payloadFingerprint: 'follow-up-task',
              dispatchState: 'accepted',
              providerItemId: 'turn-1',
              reason: null,
              submittedAt: 1,
              resolvedAt: 2
            }
          }
        }
      }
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
            { from: ADDRESS_X, objective: 'Answer questions via worker follow-ups' },
            { sessionId: SESSION_X }
          )
        )
      ).run
    )
    const reads: QuestionPartyReads = {
      liveSession: (root) => root,
      chatRunning: async (sessionId) => runningChats.has(sessionId),
      chatReceiving: (mailbox) => {
        if (mailbox === `run:${runId}`) {
          return SESSION_X
        }
        if (mailbox.startsWith('orca_session_id:')) {
          const id = mailbox.slice('orca_session_id:'.length)
          return h.records.has(id) ? id : null
        }
        if (mailbox.startsWith('dispatch:')) {
          const id = mailbox.slice('dispatch:'.length)
          return h.db.getDispatchContextById(id)?.assignee_orca_session_id ?? null
        }
        return null
      },
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false
    }
    reconciler = new QuestionReconciler(h.db, {
      reads,
      notices: (taker, messageIds) => botQuestionNotices(h.runtime, taker, messageIds),
      sessionParty: (sessionId) => `session:${sessionId}`,
      terminalParty: () => null
    })
    stopReconciler = reconciler.start()
  })

  afterEach(async () => {
    stopReconciler()
    await quiesce(reconciler)
    h.close()
    vi.restoreAllMocks()
  })

  it('delivers a late answer to the asking chat without reopening its completed Dispatch mailbox', async () => {
    const task = h.db.createTask({ runId, spec: 'Check a decision' })
    const dispatch = createRootDispatch(h.db, task.id, ADDRESS_ASKER)
    const { question } = h.db.createQuestion({
      runId,
      dispatchId: dispatch.id,
      askerHandle: ADDRESS_ASKER,
      question: 'May I continue?'
    })
    h.db.settleWorkerReport({
      taskId: task.id,
      dispatchId: dispatch.id,
      outcome: 'succeeded',
      result: 'Investigation finished'
    })
    resultOf(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.reply',
          { from: ADDRESS_X, id: question.message_id, body: 'Continue.' },
          { sessionId: SESSION_X }
        )
      )
    )

    const answerId = h.db.getQuestion(question.message_id)?.answer_message_id
    const answer = answerId && h.db.getMessageById(answerId)
    expect(answer).toMatchObject({ to_handle: ADDRESS_ASKER, body: 'Continue.' })
    expect(structuredMailboxCustody(ADDRESS_ASKER, h.db)).toMatchObject({
      sessionId: SESSION_ASKER
    })
    expect(structuredMailboxCustody(`dispatch:${dispatch.id}`, h.db)).toBe('elsewhere')
  })

  it('refuses to record an answer after releasing the asking worker', () => {
    const { dispatchId, taskId, handle } = setupWorker(SESSION_Y, 'running')
    const { question } = h.db.createQuestion({
      runId,
      dispatchId,
      askerHandle: handle,
      question: 'May I continue?'
    })
    h.db.settleWorkerReport({ taskId, dispatchId, outcome: 'succeeded', result: 'Done' })
    const release = h.db.requestWorkerTerminalRelease(dispatchId)
    if (release.disposition !== 'requested') {
      throw new Error('Expected the terminal to be ready for release')
    }
    h.db.settleWorkerTerminalRelease(release.resource.id, dispatchId)

    expect(() =>
      h.db.answerQuestion({
        runId,
        messageId: question.message_id,
        consumerGeneration: h.db.getRun(runId)!.consumer_generation,
        body: 'Continue.'
      })
    ).toThrow(expect.objectContaining({ code: 'dispatch_inactive' }))
    expect(h.db.getQuestion(question.message_id)?.answer_message_id).toBeNull()
  })

  it('holds the question across 2 finished-worker follow-ups with --for and delivers one answer once they finish', async () => {
    const w1 = setupWorker(SESSION_Y, 'finished')
    const w2 = setupWorker(SESSION_W2, 'finished')
    const questionId = admitAndTakeQuestion('jinjing-linked')
    await quiesce(reconciler)

    const followUp1 = await sendToDispatch(w1.dispatchId, {
      subject: 'Check repo 1',
      body: 'Investigate repo 1 for the question',
      forQuestion: questionId
    })
    const followUp2 = await sendToDispatch(w2.dispatchId, {
      subject: 'Check repo 2',
      body: 'Investigate repo 2 for the question',
      forQuestion: questionId
    })

    const d1 = String(followUp1.dispatchId)
    const d2 = String(followUp2.dispatchId)
    expect(followUp1).toMatchObject({
      delivery: 'reopened',
      forQuestion: { question: questionId, linked: true }
    })
    expect(followUp2).toMatchObject({
      delivery: 'reopened',
      forQuestion: { question: questionId, linked: true }
    })
    expect(followUp1.openQuestion).toBeUndefined()
    expect(followUp2.openQuestion).toBeUndefined()
    expect(h.db.getDispatchContextById(d1)?.for_message_id).toBe(questionId)
    expect(h.db.getDispatchContextById(d2)?.for_message_id).toBe(questionId)

    // Bot ends its turn with NO_REPLY while both follow-up workers are running.
    runningChats.delete(SESSION_X)
    reconciler.chatObserved(SESSION_X, false)
    await quiesce(reconciler)

    expect(h.db.getBotRequestOutcome(questionId)).toBeNull()
    expect(askerMail(questionId)).toEqual([])

    // Worker 1 finishes; bot wakes, reads its report, and waits on Worker 2.
    await reportDone(w1, followUp1.taskId, d1, 'Repo 1 looks good.')
    h.db.markAsRead(unreadIds(`run:${runId}`), { kind: 'session', sessionId: SESSION_X })
    reconciler.chatObserved(SESSION_X, false)
    await quiesce(reconciler)

    expect(h.db.getBotRequestOutcome(questionId)).toBeNull()
    expect(askerMail(questionId)).toEqual([])

    // Worker 2 finishes; its worker_done wakes the bot, which answers the question once.
    await reportDone(w2, followUp2.taskId, d2, 'Repo 2 looks good too.')
    await quiesce(reconciler)
    expect(h.db.getBotRequestOutcome(questionId)).toBeNull()

    runningChats.add(SESSION_X)
    h.db.markAsRead(unreadIds(`run:${runId}`), { kind: 'session', sessionId: SESSION_X })
    resultOf(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.reply',
          { from: ADDRESS_X, id: questionId, body: 'Both repos look good.' },
          { sessionId: SESSION_X }
        )
      )
    )
    runningChats.delete(SESSION_X)
    reconciler.chatObserved(SESSION_X, false)
    await quiesce(reconciler)

    expect(h.db.getBotRequestOutcome(questionId)).toBe('answered')
    const replies = askerMail(questionId)
    expect(replies).toHaveLength(1)
    expect(replies[0]?.body).toBe('Both repos look good.')
  })

  it('still bounces when follow-ups omit --for and reminds with the real send --for option', async () => {
    const w1 = setupWorker(SESSION_Y, 'finished')
    const w2 = setupWorker(SESSION_W2, 'finished')
    const questionId = admitAndTakeQuestion('jinjing-unlinked')
    await quiesce(reconciler)

    const followUp1 = await sendToDispatch(w1.dispatchId, {
      subject: 'Check repo 1',
      body: 'Investigate repo 1'
    })
    const followUp2 = await sendToDispatch(w2.dispatchId, {
      subject: 'Check repo 2',
      body: 'Investigate repo 2'
    })

    const d1 = String(followUp1.dispatchId)
    const d2 = String(followUp2.dispatchId)
    expect(h.db.getDispatchContextById(d1)?.for_message_id).toBeNull()
    expect(h.db.getDispatchContextById(d2)?.for_message_id).toBeNull()
    expect(followUp1.openQuestion).toContain(
      `orchestration send --to dispatch:${d1} --for ${questionId} --subject "<summary>"`
    )
    expect(followUp2.openQuestion).toContain(
      `orchestration send --to dispatch:${d2} --for ${questionId} --subject "<summary>"`
    )

    // Worker-start's own reminder stays unchanged.
    const nativeSession = testOrcaSessionId('3d4e5f6a-7b8c-4d9e-0f1a-2b3c4d5e6f7a')
    h.records.set(nativeSession, sessionRecord(nativeSession))
    visible.add(nativeSession)
    const started = resultOf(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.workerStart',
          {
            from: ADDRESS_X,
            run: runId,
            spec: 'Fresh worker without --for',
            terminal: formatOrcaSessionAddress(nativeSession)
          },
          { sessionId: SESSION_X }
        )
      )
    )
    expect(started.openQuestion).toBe(
      `You have an open question from Ranger (${questionId}). If this worker is for it, add --for ${questionId}.`
    )

    // Nothing was auto-attached, so ending the bot's turn bounces immediately as unanswered.
    runningChats.delete(SESSION_X)
    reconciler.chatObserved(SESSION_X, false)
    await quiesce(reconciler)

    expect(h.db.getBotRequestOutcome(questionId)).toBe('unanswered')
    const notices = askerMail(questionId)
    expect(notices).toHaveLength(1)
    expect(notices[0]?.body).toContain('ended its turn without answering your question')
  })

  it('links a running worker on steer with --for, holds while busy, and tells once after it stops', async () => {
    const running = setupWorker(SESSION_Y, 'running')
    const questionId = admitAndTakeQuestion('steer-running')
    await quiesce(reconciler)

    const steered = await sendToDispatch(running.dispatchId, {
      subject: 'Also check this',
      body: 'Answer the question while you are in there',
      forQuestion: questionId
    })
    expect(steered).toMatchObject({
      message: { to_handle: `dispatch:${running.dispatchId}` },
      forQuestion: { question: questionId, linked: true }
    })
    expect(h.db.getDispatchContextById(running.dispatchId)?.for_message_id).toBe(questionId)

    runningChats.delete(SESSION_X)
    reconciler.chatObserved(SESSION_X, false)
    await quiesce(reconciler)
    expect(h.db.getBotRequestOutcome(questionId)).toBeNull()
    expect(askerMail(questionId)).toEqual([])

    h.db.markAsRead(unreadIds(`dispatch:${running.dispatchId}`), {
      kind: 'session',
      sessionId: SESSION_Y
    })
    runningChats.delete(SESSION_Y)
    reconciler.chatObserved(SESSION_Y, false)
    await quiesce(reconciler)
    expect(h.db.getBotRequestOutcome(questionId)).toBe('unanswered')
    expect(askerMail(questionId)).toHaveLength(1)

    h.db.completeDispatch(running.dispatchId)
    reconciler.chatObserved(SESSION_X, false)
    await quiesce(reconciler)
    expect(askerMail(questionId)).toHaveLength(1)
  })

  it('refuses to overwrite an open link when the same chat sends a second --for, and allows linking once closed', async () => {
    const running = setupWorker(SESSION_Y, 'running')
    const q1 = admitAndTakeQuestion('same-chat-q1')
    const q2 = admitAndTakeQuestion('same-chat-q2')
    await quiesce(reconciler)

    const first = await sendToDispatch(running.dispatchId, {
      subject: 'Work on Q1',
      forQuestion: q1
    })
    expect(first.forQuestion).toEqual({ question: q1, linked: true })
    expect(h.db.getDispatchContextById(running.dispatchId)?.for_message_id).toBe(q1)

    const second = await sendToDispatch(running.dispatchId, {
      subject: 'Work on Q2',
      forQuestion: q2
    })
    expect(second.forQuestion).toEqual({
      question: q2,
      linked: false,
      why: `Dispatch ${running.dispatchId} is already tied to open question ${q1}; start a new worker for ${q2}`
    })
    expect(h.db.getDispatchContextById(running.dispatchId)?.for_message_id).toBe(q1)

    runningChats.delete(SESSION_X)
    reconciler.chatObserved(SESSION_X, false)
    await quiesce(reconciler)
    expect(h.db.getBotRequestOutcome(q1)).toBeNull()
    expect(askerMail(q1)).toEqual([])
    expect(h.db.getBotRequestOutcome(q2)).toBe('unanswered')

    // Once Q1 is closed, the same running worker can be linked to a new open question Q3.
    h.db.recordBotAnswer(q1)
    const q3 = admitAndTakeQuestion('same-chat-q3')
    await quiesce(reconciler)
    const third = await sendToDispatch(running.dispatchId, {
      subject: 'Work on Q3',
      forQuestion: q3
    })
    expect(third.forQuestion).toEqual({ question: q3, linked: true })
    expect(h.db.getDispatchContextById(running.dispatchId)?.for_message_id).toBe(q3)
  })

  it('refuses to overwrite an open link when another chat sends --for to the same running worker', async () => {
    const running = setupWorker(SESSION_Y, 'running')
    const q1 = admitAndTakeQuestion('cross-chat-q1', SESSION_X, ADDRESS_X)
    const q2 = admitAndTakeQuestion('cross-chat-q2', SESSION_OTHER, ADDRESS_OTHER)
    await quiesce(reconciler)

    const first = await sendToDispatch(running.dispatchId, {
      subject: 'Work on Q1',
      forQuestion: q1
    })
    expect(first.forQuestion).toEqual({ question: q1, linked: true })

    const stolen = await sendToDispatch(running.dispatchId, {
      from: ADDRESS_OTHER,
      sessionId: SESSION_OTHER,
      subject: 'Work on Q2',
      forQuestion: q2
    })
    expect(stolen.forQuestion).toEqual({
      question: q2,
      linked: false,
      why: `Dispatch ${running.dispatchId} is already tied to open question ${q1}; start a new worker for ${q2}`
    })
    expect(h.db.getDispatchContextById(running.dispatchId)?.for_message_id).toBe(q1)

    runningChats.delete(SESSION_X)
    reconciler.chatObserved(SESSION_X, false)
    await quiesce(reconciler)
    expect(h.db.getBotRequestOutcome(q1)).toBeNull()
    expect(askerMail(q1)).toEqual([])
  })

  it('matches worker-start --for behavior on closed questions, other agents questions, non-dispatch targets, and paired servers', async () => {
    const closedQuestion = admitAndTakeQuestion('closed-q')
    h.db.recordBotAnswer(closedQuestion)
    const othersQuestion = admitAndTakeQuestion('others-q', SESSION_OTHER, ADDRESS_OTHER)
    await quiesce(reconciler)

    const nativeClosed = testOrcaSessionId('4e5f6a7b-8c9d-4e0f-1a2b-3c4d5e6f7a8b')
    const nativeOther = testOrcaSessionId('5f6a7b8c-9d0e-4f1a-2b3c-4d5e6f7a8b9c')
    h.records.set(nativeClosed, sessionRecord(nativeClosed))
    h.records.set(nativeOther, sessionRecord(nativeOther))
    visible.add(nativeClosed)
    visible.add(nativeOther)

    // Baseline worker-start --for results (unchanged from main).
    const startClosed = resultOf(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.workerStart',
          {
            from: ADDRESS_X,
            run: runId,
            spec: 'Worker for closed question',
            terminal: formatOrcaSessionAddress(nativeClosed),
            forQuestion: closedQuestion
          },
          { sessionId: SESSION_X }
        )
      )
    )
    const startOther = resultOf(
      await h.dispatch(
        orchestrationRequest(
          'orchestration.workerStart',
          {
            from: ADDRESS_X,
            run: runId,
            spec: 'Worker for someone elses question',
            terminal: formatOrcaSessionAddress(nativeOther),
            forQuestion: othersQuestion
          },
          { sessionId: SESSION_X }
        )
      )
    )
    expect(startClosed.forQuestion).toEqual({ question: closedQuestion, linked: true })
    expect(startOther.forQuestion).toEqual({
      question: othersQuestion,
      linked: false,
      why: `${othersQuestion} was taken by someone else`
    })
    expect(h.db.getDispatchContextById(String(startOther.dispatchId))?.for_message_id).toBeNull()

    // Finished follow-ups and running steers match worker-start --for identically.
    const finished1 = setupWorker(SESSION_Y, 'finished')
    const finished2 = setupWorker(SESSION_W2, 'finished')
    const followUpClosed = await sendToDispatch(finished1.dispatchId, {
      subject: 'Follow up closed',
      forQuestion: closedQuestion
    })
    const followUpOther = await sendToDispatch(finished2.dispatchId, {
      subject: 'Follow up other',
      forQuestion: othersQuestion
    })
    expect(followUpClosed.forQuestion).toEqual(startClosed.forQuestion)
    expect(followUpOther.forQuestion).toEqual(startOther.forQuestion)
    expect(h.db.getDispatchContextById(String(followUpOther.dispatchId))?.for_message_id).toBeNull()

    const runningId = String(followUpOther.dispatchId)
    const steerOther = await sendToDispatch(runningId, {
      subject: 'Steer other',
      forQuestion: othersQuestion
    })
    const steerClosed = await sendToDispatch(runningId, {
      subject: 'Steer closed',
      forQuestion: closedQuestion
    })
    expect(steerOther.forQuestion).toEqual(startOther.forQuestion)
    expect(steerClosed.forQuestion).toEqual(startClosed.forQuestion)

    // Non-dispatch targets and --on peer mail are refused by SendParams.
    for (const badParams of [
      { from: ADDRESS_X, to: `run:${runId}`, subject: 'Not dispatch', forQuestion: closedQuestion },
      { from: ADDRESS_X, to: 'bot:docs', subject: 'Not dispatch', forQuestion: closedQuestion },
      { from: ADDRESS_X, to: '@all', subject: 'Not dispatch', forQuestion: closedQuestion },
      { from: ADDRESS_X, subject: 'No target', forQuestion: closedQuestion }
    ]) {
      const response = await h.dispatch(
        orchestrationRequest('orchestration.send', badParams, { sessionId: SESSION_X })
      )
      expect(response).toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: expect.stringContaining('--for requires --to dispatch:<id>.')
        }
      })
    }

    const peerMailRefused = await h.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          from: ADDRESS_X,
          to: 'term_remote',
          on: 'server',
          subject: 'Peer mail',
          forQuestion: closedQuestion
        },
        { sessionId: SESSION_X }
      )
    )
    expect(peerMailRefused).toMatchObject({
      ok: false,
      error: {
        code: 'invalid_argument',
        message: expect.stringContaining('not --on or --on-client peer mail')
      }
    })

    // Paired-server remote-owned dispatch strips forQuestion and reports unlinkedOnPairedComputer.
    const server: OrchestrationWorkerServer = {
      environmentId: 'env_peer',
      name: 'LinuxBox',
      peerFingerprint: 'fp_peer',
      homePeerFingerprint: 'fp_home',
      pairingRevision: 1
    }
    const link = openRemoteRunLink(h.db, runId, server)
    adoptRemoteAttempt(h.db, link, {
      taskId: 'task_remote_1',
      dispatchId: 'ctx_remote_1',
      worktreeId: 'wt_1'
    })
    const openQuestion = admitAndTakeQuestion('paired-q')
    vi.spyOn(h.runtime, 'resolveOrchestrationWorkerServer').mockResolvedValue(server)
    const callServer = vi
      .spyOn(h.runtime, 'callOrchestrationWorkerServer')
      .mockResolvedValue({ message: { id: 'msg_remote_1' } })
    const sendMethod = eraseRpcMethods(ORCHESTRATION_SEND_METHODS)[0]!
    const remoteParams = {
      from: ADDRESS_X,
      to: 'dispatch:ctx_remote_1',
      subject: 'Continue remote',
      body: 'Check remotely',
      forQuestion: openQuestion
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes a local session caller context to routeRemoteOwnedCall.
    const remoteCtx = {
      runtime: h.runtime,
      orchestrationCaller: {
        kind: 'session',
        address: ADDRESS_X,
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: SESSION_X
      }
    } as unknown as RpcContext
    const routed = await routeRemoteOwnedCall(
      h.runtime,
      sendMethod,
      { id: 'r-remote', authToken: '', method: 'orchestration.send', params: remoteParams },
      remoteParams,
      remoteCtx
    )
    expect(routed).toMatchObject({
      handled: true,
      result: {
        message: { id: 'msg_remote_1' },
        forQuestion: {
          question: openQuestion,
          linked: false,
          why: "a worker on a paired computer can't be linked to a question"
        }
      }
    })
    expect(callServer).toHaveBeenCalledTimes(1)
    expect(callServer.mock.calls[0]?.[2]).not.toHaveProperty('forQuestion')
  })
})
