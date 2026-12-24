import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { formatOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import { makeTestBot } from '../../../../../bots/bot.test-fixture'
import { getFollowUpDispatch } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { getQuestionTaker } from '../../../../orchestration/db/messages/mail-taker'
import {
  listenForQuestionEdges,
  type QuestionEdge
} from '../../../../orchestration/db/messages/question-edges'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { RpcDispatcher } from '../../../dispatcher'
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
} from '../../../orchestration/callers/session.test-fixture'
import { memoryBotItemsRemote } from './bot-recipient.test-fixture'
import { ORCHESTRATION_SEND_METHODS } from './send-methods'

const hostRef = vi.hoisted((): { current: object | null } => ({ current: null }))
vi.mock(
  '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)

const SESSION_ASKER = testOrcaSessionId('1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e')
const ADDRESS_ASKER = formatOrcaSessionAddress(SESSION_ASKER)
const BOT_FOLDER_ID = 'bot-docs'
const BOT_HOME_WORKSPACE = folderWorkspaceKey(BOT_FOLDER_ID)
const hostScope = JSON.stringify({ kind: 'local', hostId: 'local' })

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

async function flushAsyncFollowThrough(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

describe('orchestration.send concurrent active-dispatch settlement race', () => {
  let h: SessionCallerHarness
  let sendDispatcher: RpcDispatcher
  let runId: string
  let visible: Set<string>
  let itemsStore: BotItemsStore | undefined

  function setupRunningWorker(
    sessionId: string,
    originRef?: string
  ): {
    dispatchId: string
    taskId: string
    handle: string
    sessionId: string
  } {
    const handle = mintStructuredWorkerHandle()
    const paneKey = mintStructuredWorkerPaneKey(sessionId)
    const processIncarnation = structuredWorkerProcessIncarnation(sessionId)
    h.records.set(sessionId, sessionRecord(sessionId))
    const { dispatch, task } = h.db.createStartingWorkerDispatch({
      taskSpec: 'Active worker task',
      taskRunId: runId,
      creator: { kind: 'session', orcaSessionId: SESSION_X },
      maxDepth: 3,
      startOptions: { agent: 'claude' },
      runtimeEpoch: h.runtime.getRuntimeId(),
      ...(originRef ? { originRef } : {})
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
    h.db.db
      .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?')
      .run(sessionId, dispatch.id)
    h.db.markWorkerDispatchReady(dispatch.id)
    visible.add(sessionId)
    return { dispatchId: dispatch.id, taskId: task.id, handle, sessionId }
  }

  function admitQuestion(rootKey: string, take: boolean): string {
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
        to: ADDRESS_X,
        subject: `Question ${rootKey}`,
        body: 'Can you verify this?',
        type: 'question'
      }
    })
    if (admitted.kind !== 'sent') {
      throw new Error(`Expected question admission, got ${admitted.kind}`)
    }
    if (take) {
      h.db.markAsRead([admitted.message.id], { kind: 'session', sessionId: SESSION_X })
    }
    return admitted.message.id
  }

  function sendToWorkerRequest(
    dispatchId: string,
    opts: { subject: string; forQuestion?: string; item?: string }
  ) {
    return orchestrationRequest(
      'orchestration.send',
      {
        from: ADDRESS_X,
        to: `dispatch:${dispatchId}`,
        subject: opts.subject,
        body: 'Urgent follow-up guidance',
        ...(opts.forQuestion ? { forQuestion: opts.forQuestion } : {}),
        ...(opts.item !== undefined ? { item: opts.item } : {})
      },
      { sessionId: SESSION_X }
    )
  }

  function workerDoneRequest(worker: {
    handle: string
    sessionId: string
    taskId: string
    dispatchId: string
  }) {
    return orchestrationRequest(
      'orchestration.send',
      {
        from: worker.handle,
        type: 'worker_done',
        subject: 'Done',
        body: 'Finished work.',
        payload: JSON.stringify({
          taskId: worker.taskId,
          dispatchId: worker.dispatchId,
          outcome: 'succeeded'
        })
      },
      { sessionId: worker.sessionId }
    )
  }

  function assertNotStranded(
    dispatchId: string,
    sendReceipt: Record<string, unknown>,
    forQuestion?: string
  ) {
    const settled = h.db.getDispatchContextById(dispatchId)
    expect(settled?.status).toBe('completed')

    // Never a success receipt for mail stranded unread in the closed mailbox.
    expect(h.db.getUnreadMessages(`dispatch:${dispatchId}`)).toEqual([])

    const followUp = getFollowUpDispatch(h.db, dispatchId)
    expect(followUp).toBeDefined()
    expect(followUp?.status).toBe('dispatched')

    if ('delivery' in sendReceipt) {
      // worker_done won: send saw the settled Dispatch and took the follow-up path directly.
      expect(sendReceipt.followUpOf).toBe(dispatchId)
      expect(sendReceipt.dispatchId).toBe(followUp?.id)
      if (forQuestion) {
        expect(sendReceipt.forQuestion).toEqual({ question: forQuestion, linked: true })
        expect(followUp?.for_message_id).toBe(forQuestion)
      }
    } else {
      // send won before settlement: mail was inserted synchronously into the active Dispatch,
      // then worker_done marked unread follow-up mail and carried it to the follow-up Dispatch.
      expect(sendReceipt.message).toMatchObject({ to_handle: `dispatch:${dispatchId}` })
      expect(h.db.getUnreadMessages(`dispatch:${followUp!.id}`).map((m) => m.subject)).toContain(
        'Urgent follow-up'
      )
      if (forQuestion) {
        expect(sendReceipt.forQuestion).toEqual({ question: forQuestion, linked: true })
        expect(settled?.for_message_id).toBe(forQuestion)
      }
    }
  }

  beforeEach(async () => {
    visible = new Set([SESSION_X, SESSION_ASKER])
    h = createSessionCallerHarness(hostRef, () => ({
      present: true,
      sessionIds: [...visible]
    }))
    h.records.set(
      SESSION_X,
      sessionRecord(SESSION_X, { location: { workspaceId: BOT_HOME_WORKSPACE } })
    )
    h.records.set(SESSION_ASKER, sessionRecord(SESSION_ASKER))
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
        const { clientOperationId } = request.envelope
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
            { from: ADDRESS_X, objective: 'Race regression check' },
            { sessionId: SESSION_X }
          )
        )
      ).run
    )
    sendDispatcher = new RpcDispatcher({
      runtime: h.runtime,
      methods: ORCHESTRATION_SEND_METHODS
    })
  })

  function setupItemForRace() {
    itemsStore = BotItemsStore.open(':memory:')
    const { uid } = itemsStore.add(
      {
        ownerBotId: 'bot_target',
        chatId: SESSION_X,
        source: { kind: 'home', title: null },
        title: 'Race-check item',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: 'bot_target', chatId: SESSION_X }
    )
    const number = itemsStore.get(uid)!.number
    const remote = memoryBotItemsRemote(itemsStore)
    vi.spyOn(h.runtime.bots, 'assertEnabled').mockImplementation(() => {})
    vi.spyOn(h.runtime.botItems, 'store').mockReturnValue(remote)
    vi.spyOn(h.runtime.botItems, 'existingStore').mockResolvedValue(remote)
    return { uid, number, remote }
  }

  /** Runs `during` inside the send's first link read, once the working worker has reported. */
  function settleDuringLinkRead(
    item: ReturnType<typeof setupItemForRace>,
    worker: ReturnType<typeof setupRunningWorker>,
    during: () => void = () => {}
  ): void {
    const baseItemsLinking = item.remote.itemsLinking
    let settled = false
    item.remote.itemsLinking = async (kind, refs, limit) => {
      const linked = await baseItemsLinking(kind, refs, limit)
      if (!settled) {
        settled = true
        resultOf(await sendDispatcher.dispatch(workerDoneRequest(worker)))
        during()
      }
      return linked
    }
  }

  afterEach(() => {
    itemsStore?.dispose()
    itemsStore = undefined
    h.close()
    vi.restoreAllMocks()
  })

  it('never strands mail in a closed mailbox when send and worker_done race (without --for)', async () => {
    const worker = setupRunningWorker(SESSION_Y)

    const [sendResponse, doneResponse] = await Promise.all([
      sendDispatcher.dispatch(
        sendToWorkerRequest(worker.dispatchId, { subject: 'Urgent follow-up' })
      ),
      sendDispatcher.dispatch(workerDoneRequest(worker))
    ])

    const sendReceipt = resultOf(sendResponse)
    const doneReceipt = resultOf(doneResponse)
    expect(doneReceipt.lifecycle).toMatchObject({
      action: 'completed',
      dispatchId: worker.dispatchId
    })

    await flushAsyncFollowThrough()
    assertNotStranded(worker.dispatchId, sendReceipt)
  })

  it('never strands mail in a closed mailbox when send --for and worker_done race', async () => {
    const worker = setupRunningWorker(SESSION_Y)
    const questionId = admitQuestion('race-with-for', true)

    const [sendResponse, doneResponse] = await Promise.all([
      sendDispatcher.dispatch(
        sendToWorkerRequest(worker.dispatchId, {
          subject: 'Urgent follow-up',
          forQuestion: questionId
        })
      ),
      sendDispatcher.dispatch(workerDoneRequest(worker))
    ])

    const sendReceipt = resultOf(sendResponse)
    const doneReceipt = resultOf(doneResponse)
    expect(doneReceipt.lifecycle).toMatchObject({
      action: 'completed',
      dispatchId: worker.dispatchId
    })

    await flushAsyncFollowThrough()
    assertNotStranded(worker.dispatchId, sendReceipt, questionId)
  })

  it('never strands mail in a closed mailbox when send --item and worker_done race', async () => {
    const item = setupItemForRace()
    const worker = setupRunningWorker(SESSION_Y, `bot-item:${item.uid}`)

    const [sendResponse, doneResponse] = await Promise.all([
      sendDispatcher.dispatch(
        sendToWorkerRequest(worker.dispatchId, {
          subject: 'Urgent follow-up',
          item: String(item.number)
        })
      ),
      sendDispatcher.dispatch(workerDoneRequest(worker))
    ])

    const sendReceipt = resultOf(sendResponse)
    const doneReceipt = resultOf(doneResponse)
    expect(doneReceipt.lifecycle).toMatchObject({
      action: 'completed',
      dispatchId: worker.dispatchId
    })

    await flushAsyncFollowThrough()
    assertNotStranded(worker.dispatchId, sendReceipt)
    expect(getFollowUpDispatch(h.db, worker.dispatchId)?.origin_ref).toBe(`bot-item:${item.uid}`)
  })

  it('follows up cleanly when worker_done settles during the --item store read', async () => {
    const item = setupItemForRace()
    const worker = setupRunningWorker(SESSION_Y, `bot-item:${item.uid}`)
    settleDuringLinkRead(item, worker)

    const sendResponse = await sendDispatcher.dispatch(
      sendToWorkerRequest(worker.dispatchId, {
        subject: 'Urgent follow-up',
        item: String(item.number)
      })
    )

    const sendReceipt = resultOf(sendResponse)
    expect(sendReceipt.delivery).toBe('follow_up')
    await flushAsyncFollowThrough()
    assertNotStranded(worker.dispatchId, sendReceipt)
    expect(getFollowUpDispatch(h.db, worker.dispatchId)?.origin_ref).toBe(`bot-item:${item.uid}`)
  })

  it('refuses the follow-up when the item closes and the worker settles during the --item check', async () => {
    const item = setupItemForRace()
    const worker = setupRunningWorker(SESSION_Y, `bot-item:${item.uid}`)
    settleDuringLinkRead(item, worker, () =>
      itemsStore!.set(
        item.uid,
        { status: 'done' },
        { kind: 'bot', botId: 'bot_target', chatId: SESSION_X }
      )
    )

    const response = await sendDispatcher.dispatch(
      sendToWorkerRequest(worker.dispatchId, {
        subject: 'Urgent follow-up',
        item: String(item.number)
      })
    )

    expect(response).toMatchObject({ ok: false, error: { code: 'item_closed' } })
    await flushAsyncFollowThrough()
    expect(getFollowUpDispatch(h.db, worker.dispatchId)).toBeUndefined()
    expect(h.db.getUnreadMessages(`dispatch:${worker.dispatchId}`)).toEqual([])
  })

  it('keeps the item on the follow-up of a link-only worker that settles during the --item check', async () => {
    const item = setupItemForRace()
    const worker = setupRunningWorker(SESSION_Y)
    itemsStore!.linkStartedWorker(item.uid, worker.dispatchId, {
      botId: 'bot_target',
      chatId: SESSION_X
    })
    settleDuringLinkRead(item, worker)

    const receipt = resultOf(
      await sendDispatcher.dispatch(
        sendToWorkerRequest(worker.dispatchId, {
          subject: 'Urgent follow-up',
          item: String(item.number)
        })
      )
    )

    expect(receipt.delivery).toBe('follow_up')
    expect(receipt.linkedItem).toMatchObject({ number: item.number, title: 'Race-check item' })
    expect(getFollowUpDispatch(h.db, worker.dispatchId)?.origin_ref).toBe(`bot-item:${item.uid}`)
  })

  it('leaves no question link or take stamp when db.insertMessage throws', async () => {
    const worker = setupRunningWorker(SESSION_Y)
    const untakenQuestionId = admitQuestion('failed-insert-untaken', false)
    // The setup's own edges arrive first: the runtime listens too.
    await Promise.resolve()
    const edges: QuestionEdge[] = []
    const unlisten = listenForQuestionEdges((edge) => edges.push(edge))
    try {
      vi.spyOn(h.db, 'insertMessage').mockImplementationOnce(() => {
        throw new Error('simulated sqlite write failure')
      })

      const response = await sendDispatcher.dispatch(
        sendToWorkerRequest(worker.dispatchId, {
          subject: 'Steer with --for',
          forQuestion: untakenQuestionId
        })
      )

      expect(response.ok).toBe(false)
      await Promise.resolve()
      expect(h.db.getDispatchContextById(worker.dispatchId)?.for_message_id).toBeNull()
      expect(getQuestionTaker(h.db, untakenQuestionId)).toBeNull()
      expect(edges).toEqual([])
    } finally {
      unlisten()
    }
  })

  it('still returns the sent receipt with a warning and logs when linking --for throws after insert', async () => {
    const worker = setupRunningWorker(SESSION_Y)
    const questionId = admitQuestion('link-throws-after-insert', true)
    const origGetMessageById = h.db.getMessageById.bind(h.db)
    vi.spyOn(h.db, 'getMessageById').mockImplementation((id) => {
      if (id === questionId) {
        throw new Error('simulated question link sqlite failure')
      }
      return origGetMessageById(id)
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const notifySpy = vi.spyOn(h.runtime, 'notifyMessageArrived')

    const response = await sendDispatcher.dispatch(
      sendToWorkerRequest(worker.dispatchId, {
        subject: 'Steer when link throws',
        forQuestion: questionId
      })
    )

    const receipt = resultOf(response)
    expect(receipt.message).toMatchObject({
      to_handle: `dispatch:${worker.dispatchId}`,
      subject: 'Steer when link throws'
    })
    expect(receipt.forQuestion).toEqual({
      question: questionId,
      linked: false,
      why: `Orca could not link Dispatch ${worker.dispatchId} to question ${questionId}`
    })
    expect(receipt.warnings).toEqual([
      {
        code: 'question_link_failed',
        recipient: `dispatch:${worker.dispatchId}`,
        message: `Message was sent, but Orca could not link Dispatch ${worker.dispatchId} to question ${questionId}.`
      }
    ])
    expect(h.db.getUnreadMessages(`dispatch:${worker.dispatchId}`).map((m) => m.subject)).toContain(
      'Steer when link throws'
    )
    expect(h.db.getDispatchContextById(worker.dispatchId)?.for_message_id).toBeNull()
    expect(notifySpy).toHaveBeenCalledWith(`dispatch:${worker.dispatchId}`, 'status')
    expect(warnSpy).toHaveBeenCalledWith(
      '[orchestration] failed to link question after send insert',
      worker.dispatchId,
      questionId,
      expect.any(Error)
    )
  })
})
