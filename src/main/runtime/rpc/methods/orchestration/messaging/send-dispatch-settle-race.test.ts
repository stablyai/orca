import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { BotsDbWorkerClient } from '../../../../../bots/db-worker/bots-db-worker-client'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import { partialRuntimeStore } from '../../../../construction/test-context/runtime-store-partial-fixture'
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
  let pendingSubmission: boolean

  function setupRunningWorker(
    sessionId: string,
    originRef?: string,
    creator = SESSION_X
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
    const { dispatch, task } = h.db.workerStarts.createStartingWorkerDispatch({
      taskSpec: 'Active worker task',
      taskRunId: runId,
      creator: { kind: 'session', orcaSessionId: creator },
      maxDepth: 3,
      startOptions: { agent: 'claude' },
      runtimeEpoch: h.runtime.parts.host.getRuntimeId(),
      ...(originRef ? { originRef } : {})
    })
    h.db.workerAuthority.prepareStartingWorkerAuthority({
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
    h.db.workerDispatches.markWorkerDispatchReady(dispatch.id)
    visible.add(sessionId)
    return { dispatchId: dispatch.id, taskId: task.id, handle, sessionId }
  }

  function admitQuestion(rootKey: string, take: boolean): string {
    const admitted = h.db.botRequests.admitBotRequest({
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
      h.db.inbox.markAsRead([admitted.message.id], { kind: 'session', sessionId: SESSION_X })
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
    const settled = h.db.dispatches.getDispatchContextById(dispatchId)
    expect(settled?.status).toBe('completed')

    // Never a success receipt for mail stranded unread in the closed mailbox.
    expect(h.db.inbox.getUnreadMessages(`dispatch:${dispatchId}`)).toEqual([])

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
      expect(
        h.db.inbox.getUnreadMessages(`dispatch:${followUp!.id}`).map((m) => m.subject)
      ).toContain('Urgent follow-up')
      if (forQuestion) {
        expect(sendReceipt.forQuestion).toEqual({ question: forQuestion, linked: true })
        expect(settled?.for_message_id).toBe(forQuestion)
      }
    }
  }

  beforeEach(async () => {
    pendingSubmission = false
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
    vi.spyOn(h.runtime.parts.bots.records, 'list').mockReturnValue([
      makeTestBot({
        id: 'bot_target',
        name: 'Docs',
        folderWorkspaceId: BOT_FOLDER_ID,
        chatSessionId: SESSION_X
      })
    ])
    const surfaces: Pick<StructuredAgentSessionHost, 'send'> & {
      tabs: Pick<StructuredAgentSessionHost['tabs'], 'isSessionTabVisible'>
      reads: Pick<StructuredAgentSessionHost['reads'], 'revealSession'>
    } = {
      tabs: { isSessionTabVisible: (sessionId) => visible.has(sessionId) },
      reads: {
        revealSession: async (sessionId) => ({
          sessionId,
          workspaceId: WORKSPACE_X,
          agent: 'claude',
          readable: true
        })
      },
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
              dispatchState: pendingSubmission ? 'pending' : 'accepted',
              providerItemId: pendingSubmission ? null : 'turn-1',
              reason: null,
              submittedAt: 1,
              resolvedAt: pendingSubmission ? null : 2
            }
          }
        }
      }
    }
    Object.assign(Reflect.get(hostRef.current!, 'reads'), surfaces.reads)
    Object.assign(hostRef.current!, {
      captureAgentStartDestination: () => null,
      tabs: surfaces.tabs,
      waitForSendSettlement: async () => undefined,
      send: surfaces.send
    })
    vi.spyOn(h.runtime.parts.catalog, 'showManagedTerminalWorkspace').mockResolvedValue(worktree)
    vi.spyOn(h.runtime.parts.workers, 'validateOrchestrationAgentLauncher').mockReturnValue()
    vi.spyOn(h.runtime.parts.chatHost, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
      supported: true
    })
    vi.spyOn(h.runtime.parts.chats, 'publishStructuredAgentSessionTab').mockImplementation(
      async (input) => {
        visible.add(input.sessionId)
      }
    )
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
    vi.spyOn(h.runtime.parts.bots.records, 'assertEnabled').mockImplementation(() => {})
    Object.assign(hostRef.current!, { hasSession: () => true, subscribeStatus: () => () => {} })
    vi.spyOn(h.runtime.parts.host, 'requireStore').mockReturnValue(partialRuntimeStore())
    vi.spyOn(BotsDbWorkerClient.prototype, 'items').mockReturnValue(remote)
    vi.spyOn(h.runtime.parts.bots.botWork, 'started').mockResolvedValue()
    h.runtime.parts.bots.botItems.store()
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
    h.runtime.parts.bots.botItems.dispose()
    itemsStore?.dispose()
    itemsStore = undefined
    h.close()
    vi.restoreAllMocks()
  })

  function setupNestedQuestion() {
    const parent = setupRunningWorker(SESSION_Y)
    const child = setupRunningWorker(SESSION_ASKER, undefined, SESSION_Y)
    const question = (to?: string) =>
      sendDispatcher.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: ADDRESS_ASKER,
            to,
            type: 'question',
            subject: 'Which branch?',
            payload: JSON.stringify({ taskId: child.taskId, dispatchId: child.dispatchId })
          },
          { sessionId: SESSION_ASKER }
        )
      )
    return { parent, child, question }
  }

  it('returns unanswered helper questions to the Run even after the parent reads them', async () => {
    const { parent, child, question } = setupNestedQuestion()
    const mailbox = `dispatch:${parent.dispatchId}`
    const id = idOf(resultOf(await question()).message)
    const read = idOf(resultOf(await question()).message)
    const explicit = idOf(resultOf(await question(mailbox)).message)
    h.db.inbox.markAsRead([read], { kind: 'session', sessionId: SESSION_Y })
    // A hold is in the question's thread, but it is not a reply.
    for (const threadId of [id, read]) {
      const from = formatOrcaSessionAddress(SESSION_Y)
      const hold = {
        from,
        to: `dispatch:${child.dispatchId}`,
        threadId,
        subject: 'Asking the user'
      }
      resultOf(
        await sendDispatcher.dispatch(
          orchestrationRequest('orchestration.send', hold, { sessionId: SESSION_Y })
        )
      )
    }
    resultOf(
      await sendDispatcher.dispatch(
        orchestrationRequest(
          'orchestration.send',
          { from: ADDRESS_X, to: mailbox, type: 'question', subject: 'For the parent' },
          { sessionId: SESSION_X }
        )
      )
    )
    expect(h.db.inbox.getMessageById(id)?.to_handle).toBe(mailbox)
    const done = workerDoneRequest(parent)
    const wake = vi.spyOn(h.runtime.parts.mail, 'notifyMessageArrived')
    resultOf(await sendDispatcher.dispatch(done))
    const inbox = h.db.inbox.getUnreadMessages(`run:${runId}`).map((m) => m.id)
    expect(inbox).toContain(read)
    expect(inbox).toContain(id)
    expect(h.db.inbox.getMessageById(explicit)?.to_handle).toBe(mailbox)
    expect(h.db.inbox.getUnreadMessages(mailbox).map((m) => m.subject)).toContain('For the parent')
    expect(wake).toHaveBeenCalledWith(`run:${runId}`, 'question')
    h.db.inbox.markAsRead([id], { kind: 'session', sessionId: SESSION_X })
    wake.mockClear()
    resultOf(await sendDispatcher.dispatch(done))
    expect(wake).toHaveBeenCalledWith(`run:${runId}`, 'question')
  })

  it('hands back only unread questions while the helper is stopping', async () => {
    const { parent, child, question } = setupNestedQuestion()
    const read = idOf(resultOf(await question()).message)
    const unread = idOf(resultOf(await question()).message)
    h.db.inbox.markAsRead([read], { kind: 'session', sessionId: SESSION_Y })
    h.db.workerStops.beginWorkerStop(child.dispatchId, h.runtime.parts.host.getRuntimeId())
    resultOf(await sendDispatcher.dispatch(workerDoneRequest(parent)))

    expect(h.db.inbox.getMessageById(read)).toMatchObject({
      to_handle: `dispatch:${parent.dispatchId}`,
      read: 1
    })
    expect(h.db.inbox.getMessageById(unread)).toMatchObject({ to_handle: `run:${runId}`, read: 0 })
  })

  it('keeps a helper question in its Run when the parent coordinates another Run', async () => {
    const { question } = setupNestedQuestion()
    const from = formatOrcaSessionAddress(SESSION_Y)
    const params = { from, objective: 'Other Run' }
    const request = orchestrationRequest('orchestration.runCreate', params, {
      sessionId: SESSION_Y
    })
    resultOf(await h.dispatch(request))
    expect(resultOf(await question()).message).toMatchObject({ to_handle: `run:${runId}` })
  })

  it('routes an unaddressed nested question to the parent while it takes mail', async () => {
    const { parent, question } = setupNestedQuestion()
    const receipt = resultOf(await question())
    expect(receipt.message).toMatchObject({ to_handle: `dispatch:${parent.dispatchId}` })
    expect(h.db.inbox.getUnreadMessages(`dispatch:${parent.dispatchId}`)).toMatchObject([
      { subject: 'Which branch?' }
    ])
    expect(resultOf(await question(`run:${runId}`)).message).toMatchObject({
      to_handle: `run:${runId}`
    })

    Object.assign(hostRef.current!, {
      captureAgentStartDestination: async () => {
        h.db.workerStops.beginWorkerStop(parent.dispatchId, h.runtime.parts.host.getRuntimeId())
        h.db.workerStops.settleWorkerStop(parent.dispatchId)
        return null
      }
    })
    expect(resultOf(await question()).message).toMatchObject({ to_handle: `run:${runId}` })
    expect(getFollowUpDispatch(h.db, parent.dispatchId)).toBeUndefined()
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
    expect(h.db.inbox.getUnreadMessages(`dispatch:${worker.dispatchId}`)).toEqual([])
  })

  async function reopenForWaitingItem() {
    const { uid, number, remote } = setupItemForRace()
    const worker = setupRunningWorker(SESSION_Y, `bot-item:${uid}`)
    resultOf(await sendDispatcher.dispatch(workerDoneRequest(worker)))
    visible.delete(SESSION_Y)
    await flushAsyncFollowThrough()
    const links = await remote.links(uid)
    expect(links.map((link) => link.ref)).toEqual([worker.dispatchId])
    const actor = { kind: 'bot', botId: 'bot_target', chatId: SESSION_X } as const
    await remote.set(uid, { status: 'waiting', note: 'Waiting for review' }, actor)

    const receipt = resultOf(
      await sendDispatcher.dispatch(
        sendToWorkerRequest(worker.dispatchId, { subject: 'Continue', item: String(number) })
      )
    )
    await flushAsyncFollowThrough()
    expect(receipt).toMatchObject({ delivery: 'reopened', linkedItem: { number } })
    return { uid, remote, links, receipt, actor }
  }

  it('picks up a waiting item when its worker reopens without linking the follow-up twice', async () => {
    const { uid, remote, links, receipt } = await reopenForWaitingItem()
    expect(receipt.state).toBe('ready')
    expect(await remote.links(uid)).toEqual(links)
    expect(await remote.get(uid)).toMatchObject({ status: 'working', waitEvent: null })
  })

  it('picks up the original wait only once when a reopened worker is confirmed later', async () => {
    pendingSubmission = true
    const { uid, remote, links, receipt, actor } = await reopenForWaitingItem()
    expect(receipt.state).toBe('outcome_unknown')
    const id = String(receipt.dispatchId)
    expect(h.db.workerDispatches.getWorkerDispatch(id)?.state).toBe('start_unknown')
    expect((await remote.get(uid))?.status).toBe('waiting')

    Object.assign(Reflect.get(hostRef.current!, 'reads'), {
      agentRunning: (session: string) => session === SESSION_Y,
      agentStarting: () => false,
      agentStartedFor: () => undefined
    })
    h.runtime.parts.mail.structuredSessionMail.onStatus({ sessionId: SESSION_Y, status: 'working' })
    await flushAsyncFollowThrough()
    expect(h.db.workerDispatches.getWorkerDispatch(id)?.state).toBe('ready')
    expect(h.db.dispatches.getDispatchContextById(id)?.status).toBe('dispatched')
    expect(await remote.links(uid)).toEqual(links)
    expect(await remote.get(uid)).toMatchObject({ status: 'working', waitEvent: null })

    const wait = await remote.set(uid, { status: 'waiting', note: 'Waiting for checks' }, actor)
    h.runtime.parts.bots.botItems.dispatchChanged(id)
    await flushAsyncFollowThrough()
    expect(await remote.get(uid)).toMatchObject({ status: 'waiting', waitEvent: wait.eventId })
  })

  it('leaves no question link or take stamp when db.insertMessage throws', async () => {
    const worker = setupRunningWorker(SESSION_Y)
    const untakenQuestionId = admitQuestion('failed-insert-untaken', false)
    // The setup's own edges arrive first: the runtime listens too.
    await Promise.resolve()
    const edges: QuestionEdge[] = []
    const unlisten = listenForQuestionEdges((edge) => edges.push(edge))
    try {
      vi.spyOn(h.db.messages, 'insertMessage').mockImplementationOnce(() => {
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
      expect(h.db.dispatches.getDispatchContextById(worker.dispatchId)?.for_message_id).toBeNull()
      expect(getQuestionTaker(h.db, untakenQuestionId)).toBeNull()
      expect(edges).toEqual([])
    } finally {
      unlisten()
    }
  })
})
