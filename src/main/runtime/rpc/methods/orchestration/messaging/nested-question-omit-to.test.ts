import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import {
  committedHandBackTypes,
  handBackReplayTargets
} from '../../../../orchestration/db/messages/helper-mailbox-hand-back'
import { RpcDispatcher } from '../../../dispatcher'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  ADDRESS_X,
  ADDRESS_Y,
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
import type * as BotChatAddress from './bot-chat-address'
import type * as BotGroupPeerMailBinding from '../../../../../bots/groups/bot-group-peer-mail-binding'
import { memoryBotItemsRemote } from './bot-recipient.test-fixture'
import { ORCHESTRATION_SEND_METHODS } from './send-methods'

const hostRef = vi.hoisted((): { current: object | null } => ({ current: null }))
const routeGate = vi.hoisted(
  (): {
    started: boolean
    wait: Promise<void> | null
    release: (() => void) | null
  } => ({ started: false, wait: null, release: null })
)
vi.mock(
  '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry',
  () => ({
    getStructuredAgentSessionHost: () => hostRef.current,
    onStructuredAgentSessionHostChanged: () => () => {}
  })
)
vi.mock('./bot-chat-address', async (importOriginal) => {
  const actual = await importOriginal<typeof BotChatAddress>()
  return {
    ...actual,
    routeBotMail: async (...args: Parameters<typeof BotChatAddress.routeBotMail>) => {
      if (routeGate.wait && args[1]?.params?.type === 'question') {
        routeGate.started = true
        await routeGate.wait
      }
      return actual.routeBotMail(...args)
    }
  }
})
const bindGate = vi.hoisted(
  (): {
    started: boolean
    wait: Promise<void> | null
    release: (() => void) | null
  } => ({ started: false, wait: null, release: null })
)
vi.mock('../../../../../bots/groups/bot-group-peer-mail-binding', async (importOriginal) => {
  const actual = await importOriginal<typeof BotGroupPeerMailBinding>()
  return {
    ...actual,
    prepareGroupMailBinding: async (
      ...args: Parameters<typeof BotGroupPeerMailBinding.prepareGroupMailBinding>
    ) => {
      if (bindGate.wait) {
        bindGate.started = true
        const wait = bindGate.wait
        bindGate.wait = null
        await wait
      }
      return actual.prepareGroupMailBinding(...args)
    }
  }
})

const SESSION_CHILD = testOrcaSessionId('2c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f')

function sentToHandle(receipt: Record<string, unknown>): string {
  const message = receipt.message
  if (!isPlainRecord(message) || typeof message.to_handle !== 'string') {
    throw new Error(`expected a sent message, got ${JSON.stringify(receipt)}`)
  }
  return message.to_handle
}

function redirectWarnings(receipt: Record<string, unknown>): { message: string }[] {
  const warnings = receipt.warnings
  if (!Array.isArray(warnings)) {
    return []
  }
  return warnings.filter(
    (warning): warning is { code: string; message: string } =>
      isPlainRecord(warning) &&
      warning.code === 'recipient_run_bound_redirect' &&
      typeof warning.message === 'string'
  )
}

async function waitForBindGate(): Promise<void> {
  for (let i = 0; i < 200 && !bindGate.started; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  expect(bindGate.started).toBe(true)
}

describe('orchestration.send omitting --to from a nested worker', () => {
  let h: SessionCallerHarness
  let sendDispatcher: RpcDispatcher
  let runId: string
  let itemsStore: BotItemsStore | undefined

  function setupRunningWorker(
    sessionId: OrcaSessionId,
    creatorSessionId: OrcaSessionId,
    requiredCreatorDispatchId?: string,
    originRef?: string
  ): { dispatchId: string; handle: string; taskId: string } {
    const handle = mintStructuredWorkerHandle()
    h.records.set(sessionId, sessionRecord(sessionId))
    const { dispatch, task } = h.db.workerStarts.createStartingWorkerDispatch({
      taskSpec: 'Nested question routing',
      taskRunId: runId,
      creator: { kind: 'session', orcaSessionId: creatorSessionId },
      maxDepth: 3,
      startOptions: { agent: 'claude' },
      runtimeEpoch: h.runtime.getRuntimeId(),
      ...(requiredCreatorDispatchId ? { requiredCreatorDispatchId } : {}),
      ...(originRef ? { originRef } : {})
    })
    h.db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey: mintStructuredWorkerPaneKey(sessionId),
      processIncarnation: structuredWorkerProcessIncarnation(sessionId),
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeId: WORKSPACE_X,
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    h.db.db
      .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?')
      .run(sessionId, dispatch.id)
    h.db.workerDispatches.markWorkerDispatchReady(dispatch.id)
    return { dispatchId: dispatch.id, handle, taskId: task.id }
  }

  function sendOmittingTo(
    worker: { handle: string; sessionId: OrcaSessionId },
    type: 'question' | 'handoff',
    subject: string
  ) {
    return sendDispatcher.dispatch(
      orchestrationRequest(
        'orchestration.send',
        { from: worker.handle, type, subject, body: 'Need the coordinator to act.' },
        { sessionId: worker.sessionId }
      )
    )
  }

  function reportDone(worker: {
    handle: string
    sessionId: OrcaSessionId
    taskId: string
    dispatchId: string
  }) {
    return sendDispatcher.dispatch(
      orchestrationRequest(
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
    )
  }

  beforeEach(async () => {
    h = createSessionCallerHarness(hostRef)
    h.records.set(SESSION_X, sessionRecord(SESSION_X))
    Object.assign(hostRef.current!, { captureAgentStartDestination: () => null })
    runId = idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { from: ADDRESS_X, objective: 'Nested question mailbox' },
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

  afterEach(() => {
    routeGate.wait = null
    routeGate.release = null
    routeGate.started = false
    bindGate.wait = null
    bindGate.release = null
    bindGate.started = false
    itemsStore?.dispose()
    itemsStore = undefined
    h.close()
    vi.restoreAllMocks()
  })

  it('routes a nested worker question with omitted --to to the live creator Dispatch', async () => {
    const parent = setupRunningWorker(SESSION_Y, SESSION_X)
    const child = setupRunningWorker(SESSION_CHILD, SESSION_Y, parent.dispatchId)
    expect(h.db.dispatches.getDispatchContextById(child.dispatchId)?.creator_dispatch_id).toBe(
      parent.dispatchId
    )

    const receipt = resultOf(
      await sendOmittingTo(
        { handle: child.handle, sessionId: SESSION_CHILD },
        'question',
        'Need clarification'
      )
    )

    expect(sentToHandle(receipt)).toBe(`dispatch:${parent.dispatchId}`)
    expect(
      h.db.inbox.getUnreadMessages(`dispatch:${parent.dispatchId}`).map((m) => m.subject)
    ).toEqual(['Need clarification'])
    expect(h.db.inbox.getUnreadMessages(`run:${runId}`).map((m) => m.subject)).not.toContain(
      'Need clarification'
    )
  })

  it('keeps a top-level worker question with omitted --to on the Run mailbox', async () => {
    const worker = setupRunningWorker(SESSION_Y, SESSION_X)
    const receipt = resultOf(
      await sendOmittingTo(
        { handle: worker.handle, sessionId: SESSION_Y },
        'question',
        'Top-level question'
      )
    )

    expect(sentToHandle(receipt)).toBe(`run:${runId}`)
    expect(h.db.inbox.getUnreadMessages(`run:${runId}`).map((m) => m.subject)).toContain(
      'Top-level question'
    )
  })

  it('keeps a nested worker handoff with omitted --to on the Run mailbox', async () => {
    const parent = setupRunningWorker(SESSION_Y, SESSION_X)
    const child = setupRunningWorker(SESSION_CHILD, SESSION_Y, parent.dispatchId)
    const receipt = resultOf(
      await sendOmittingTo(
        { handle: child.handle, sessionId: SESSION_CHILD },
        'handoff',
        'Need a new owner'
      )
    )

    expect(sentToHandle(receipt)).toBe(`run:${runId}`)
    expect(
      h.db.inbox.getUnreadMessages(`dispatch:${parent.dispatchId}`).map((m) => m.subject)
    ).not.toContain('Need a new owner')
  })

  it('hands an unread nested question back to the Run when the parent settles unread', async () => {
    const parent = setupRunningWorker(SESSION_Y, SESSION_X)
    const child = setupRunningWorker(SESSION_CHILD, SESSION_Y, parent.dispatchId)
    resultOf(
      await sendOmittingTo(
        { handle: child.handle, sessionId: SESSION_CHILD },
        'question',
        'Need clarification'
      )
    )
    const notify = vi.spyOn(h.runtime, 'notifyMessageArrived')

    resultOf(
      await reportDone({
        handle: parent.handle,
        sessionId: SESSION_Y,
        taskId: parent.taskId,
        dispatchId: parent.dispatchId
      })
    )
    await Promise.resolve()

    const handed = h.db.inbox
      .getUnreadMessages(`run:${runId}`)
      .find((message) => message.subject === 'Need clarification')
    expect(h.db.dispatches.getDispatchContextById(parent.dispatchId)?.status).toBe('completed')
    expect(
      h.db.inbox.getUnreadMessages(`dispatch:${parent.dispatchId}`).map((m) => m.subject)
    ).not.toContain('Need clarification')
    expect(handed).toBeTruthy()
    expect(
      committedHandBackTypes(h.db, {
        mailbox: `run:${runId}`,
        messageIds: [handed!.id],
        types: ['question']
      })
    ).toEqual(['question'])
    expect(handBackReplayTargets(h.db, parent.dispatchId)).toContainEqual({
      to: `run:${runId}`,
      type: 'question'
    })
    expect(notify).toHaveBeenCalledWith(`run:${runId}`, 'question')
  })

  it('does not hand a closed nested ask back to the Run after the child settles', async () => {
    const parent = setupRunningWorker(SESSION_Y, SESSION_X)
    const child = setupRunningWorker(SESSION_CHILD, SESSION_Y, parent.dispatchId)
    // createQuestion is the row orchestration.ask writes after dispatchReportMailbox routing.
    const asked = h.db.questions.createQuestion({
      runId,
      dispatchId: child.dispatchId,
      askerHandle: child.handle,
      question: 'Need a decision?',
      to: `dispatch:${parent.dispatchId}`
    }).message
    expect(h.db.questions.getQuestion(asked.id)?.status).toBe('pending')

    resultOf(
      await reportDone({
        handle: child.handle,
        sessionId: SESSION_CHILD,
        taskId: child.taskId,
        dispatchId: child.dispatchId
      })
    )
    expect(h.db.questions.getQuestion(asked.id)?.status).toBe('closed')
    expect(h.db.inbox.getMessageById(asked.id)?.to_handle).toBe(`dispatch:${parent.dispatchId}`)
    expect(h.db.inbox.getMessageById(asked.id)?.read).toBe(0)
    const notify = vi.spyOn(h.runtime, 'notifyMessageArrived')

    resultOf(
      await reportDone({
        handle: parent.handle,
        sessionId: SESSION_Y,
        taskId: parent.taskId,
        dispatchId: parent.dispatchId
      })
    )
    await Promise.resolve()

    expect(h.db.dispatches.getDispatchContextById(parent.dispatchId)?.status).toBe('completed')
    expect(h.db.inbox.getMessageById(asked.id)?.to_handle).toBe(`dispatch:${parent.dispatchId}`)
    expect(h.db.inbox.getUnreadMessages(`run:${runId}`).map((message) => message.id)).not.toContain(
      asked.id
    )
    expect(
      committedHandBackTypes(h.db, {
        mailbox: `run:${runId}`,
        messageIds: [asked.id],
        types: ['question']
      })
    ).toEqual([])
    expect(handBackReplayTargets(h.db, parent.dispatchId)).not.toContainEqual({
      to: `run:${runId}`,
      type: 'question'
    })
    expect(notify).not.toHaveBeenCalledWith(`run:${runId}`, 'question')
  })

  it('does not strand or reject a nested omitted question when the parent settles during send', async () => {
    const parent = setupRunningWorker(SESSION_Y, SESSION_X)
    const child = setupRunningWorker(SESSION_CHILD, SESSION_Y, parent.dispatchId)
    routeGate.started = false
    routeGate.wait = new Promise<void>((resolve) => {
      routeGate.release = resolve
    })

    const sendPromise = sendOmittingTo(
      { handle: child.handle, sessionId: SESSION_CHILD },
      'question',
      'Need clarification'
    )
    for (let i = 0; i < 40 && !routeGate.started; i++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(routeGate.started).toBe(true)

    resultOf(
      await reportDone({
        handle: parent.handle,
        sessionId: SESSION_Y,
        taskId: parent.taskId,
        dispatchId: parent.dispatchId
      })
    )
    expect(h.db.dispatches.getDispatchContextById(parent.dispatchId)?.status).toBe('completed')
    routeGate.release?.()
    routeGate.wait = null

    const sendResponse = await sendPromise
    expect(
      h.db.inbox
        .getUnreadMessages(`dispatch:${parent.dispatchId}`)
        .map((message) => message.subject)
    ).not.toContain('Need clarification')

    const receipt = resultOf(sendResponse)
    expect(sentToHandle(receipt)).toBe(`run:${runId}`)
    expect(
      h.db.inbox.getUnreadMessages(`run:${runId}`).map((message) => message.subject)
    ).toContain('Need clarification')
  })

  it('does not reject a nested omitted question when the parent settles during the --item check', async () => {
    itemsStore = BotItemsStore.open(':memory:')
    const { uid } = itemsStore.add(
      {
        ownerBotId: 'bot_target',
        chatId: SESSION_X,
        source: { kind: 'home', title: null },
        title: 'Nested item',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: 'bot_target', chatId: SESSION_X }
    )
    const itemNumber = itemsStore.get(uid)!.number
    const remote = memoryBotItemsRemote(itemsStore)
    vi.spyOn(h.runtime.botItems, 'existingStore').mockResolvedValue(remote)
    const parent = setupRunningWorker(SESSION_Y, SESSION_X, undefined, `bot-item:${uid}`)
    const child = setupRunningWorker(SESSION_CHILD, SESSION_Y, parent.dispatchId)
    const baseItemsLinking = remote.itemsLinking
    let settled = false
    remote.itemsLinking = async (kind, refs, limit) => {
      const linked = await baseItemsLinking(kind, refs, limit)
      if (!settled) {
        settled = true
        resultOf(
          await reportDone({
            handle: parent.handle,
            sessionId: SESSION_Y,
            taskId: parent.taskId,
            dispatchId: parent.dispatchId
          })
        )
      }
      return linked
    }

    const receipt = resultOf(
      await sendDispatcher.dispatch(
        orchestrationRequest(
          'orchestration.send',
          {
            from: child.handle,
            type: 'question',
            subject: 'Need item clarification',
            body: 'Need the coordinator to act.',
            item: String(itemNumber)
          },
          { sessionId: SESSION_CHILD }
        )
      )
    )

    expect(settled).toBe(true)
    expect(h.db.dispatches.getDispatchContextById(parent.dispatchId)?.status).toBe('completed')
    expect(sentToHandle(receipt)).toBe(`run:${runId}`)
    expect(
      h.db.inbox.getUnreadMessages(`run:${runId}`).map((message) => message.subject)
    ).toContain('Need item clarification')
    expect(
      h.db.inbox
        .getUnreadMessages(`dispatch:${parent.dispatchId}`)
        .map((message) => message.subject)
    ).not.toContain('Need item clarification')
  })

  it('does not reject a nested omitted question when the parent settles during an unmatched --item check', async () => {
    itemsStore = BotItemsStore.open(':memory:')
    const { uid } = itemsStore.add(
      {
        ownerBotId: 'bot_target',
        chatId: SESSION_X,
        source: { kind: 'home', title: null },
        title: 'Other item',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: 'bot_target', chatId: SESSION_X }
    )
    const itemNumber = itemsStore.get(uid)!.number
    const remote = memoryBotItemsRemote(itemsStore)
    vi.spyOn(h.runtime.botItems, 'existingStore').mockResolvedValue(remote)
    const parent = setupRunningWorker(SESSION_Y, SESSION_X)
    const child = setupRunningWorker(SESSION_CHILD, SESSION_Y, parent.dispatchId)
    const baseItemsLinking = remote.itemsLinking
    let settled = false
    remote.itemsLinking = async (kind, refs, limit) => {
      const linked = await baseItemsLinking(kind, refs, limit)
      if (!settled) {
        settled = true
        resultOf(
          await reportDone({
            handle: parent.handle,
            sessionId: SESSION_Y,
            taskId: parent.taskId,
            dispatchId: parent.dispatchId
          })
        )
      }
      return linked
    }

    const sendResponse = await sendDispatcher.dispatch(
      orchestrationRequest(
        'orchestration.send',
        {
          from: child.handle,
          type: 'question',
          subject: 'Need unmatched item clarification',
          body: 'Need the coordinator to act.',
          item: String(itemNumber)
        },
        { sessionId: SESSION_CHILD }
      )
    )

    expect(settled).toBe(true)
    expect(h.db.dispatches.getDispatchContextById(parent.dispatchId)?.status).toBe('completed')
    const receipt = resultOf(sendResponse)
    expect(sentToHandle(receipt)).toBe(`run:${runId}`)
    expect(
      h.db.inbox.getUnreadMessages(`run:${runId}`).map((message) => message.subject)
    ).toContain('Need unmatched item clarification')
  })

  it('does not reject a finished nested omitted question when the parent settles during send', async () => {
    const parent = setupRunningWorker(SESSION_Y, SESSION_X)
    const child = setupRunningWorker(SESSION_CHILD, SESSION_Y, parent.dispatchId)
    resultOf(
      await reportDone({
        handle: child.handle,
        sessionId: SESSION_CHILD,
        taskId: child.taskId,
        dispatchId: child.dispatchId
      })
    )
    expect(h.db.dispatches.getDispatchContextById(child.dispatchId)?.status).toBe('completed')

    routeGate.started = false
    routeGate.wait = new Promise<void>((resolve) => {
      routeGate.release = resolve
    })
    const sendPromise = sendOmittingTo(
      { handle: child.handle, sessionId: SESSION_CHILD },
      'question',
      'Late clarification'
    )
    for (let i = 0; i < 40 && !routeGate.started; i++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(routeGate.started).toBe(true)

    resultOf(
      await reportDone({
        handle: parent.handle,
        sessionId: SESSION_Y,
        taskId: parent.taskId,
        dispatchId: parent.dispatchId
      })
    )
    routeGate.release?.()
    routeGate.wait = null

    const sendResponse = await sendPromise
    const receipt = resultOf(sendResponse)
    expect(sentToHandle(receipt)).toBe(`run:${runId}`)
    expect(
      h.db.inbox.getUnreadMessages(`run:${runId}`).map((message) => message.subject)
    ).toContain('Late clarification')
    expect(
      h.db.inbox
        .getUnreadMessages(`dispatch:${parent.dispatchId}`)
        .map((message) => message.subject)
    ).not.toContain('Late clarification')
  })

  it('keeps a nested omitted question readable after the parent redirects to a coordinated Run', async () => {
    const parent = setupRunningWorker(SESSION_Y, SESSION_X)
    const child = setupRunningWorker(SESSION_CHILD, SESSION_Y, parent.dispatchId)
    const nestedRunId = idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { from: ADDRESS_Y, objective: 'Parent coordinator run' },
            { sessionId: SESSION_Y }
          )
        )
      ).run
    )
    expect(h.db.dispatches.getDispatchContextById(parent.dispatchId)?.status).toBe('dispatched')

    const receipt = resultOf(
      await sendOmittingTo(
        { handle: child.handle, sessionId: SESSION_CHILD },
        'question',
        'Need nested coordinator'
      )
    )
    const stored = h.db.inbox
      .getUnreadMessages(`run:${nestedRunId}`)
      .find((message) => message.subject === 'Need nested coordinator')

    expect(sentToHandle(receipt)).toBe(`run:${nestedRunId}`)
    expect(stored).toBeTruthy()
    expect(stored?.run_id).toBe(nestedRunId)
    expect(
      h.db.inbox.getUnreadMessages(`run:${runId}`).map((message) => message.subject)
    ).not.toContain('Need nested coordinator')
    expect(redirectWarnings(receipt).map((warning) => warning.message)).toEqual([
      `dispatch:${parent.dispatchId} is assigned to a terminal that now coordinates Run ${nestedRunId}; queued for run:${nestedRunId}, the mailbox that terminal reads.`
    ])
  })

  it('falls a nested omitted question back to the original Run when the redirected parent settles before commit', async () => {
    const parent = setupRunningWorker(SESSION_Y, SESSION_X)
    const child = setupRunningWorker(SESSION_CHILD, SESSION_Y, parent.dispatchId)
    const nestedRunId = idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { from: ADDRESS_Y, objective: 'Parent coordinator run' },
            { sessionId: SESSION_Y }
          )
        )
      ).run
    )
    bindGate.started = false
    bindGate.wait = new Promise<void>((resolve) => {
      bindGate.release = resolve
    })
    const sendPromise = sendOmittingTo(
      { handle: child.handle, sessionId: SESSION_CHILD },
      'question',
      'Need nested coordinator after settle'
    )
    await waitForBindGate()
    resultOf(
      await reportDone({
        handle: parent.handle,
        sessionId: SESSION_Y,
        taskId: parent.taskId,
        dispatchId: parent.dispatchId
      })
    )
    bindGate.release?.()
    bindGate.wait = null

    const receipt = resultOf(await sendPromise)
    expect(sentToHandle(receipt)).toBe(`run:${runId}`)
    expect(
      h.db.inbox.getUnreadMessages(`run:${runId}`).map((message) => message.subject)
    ).toContain('Need nested coordinator after settle')
    expect(
      h.db.inbox.getUnreadMessages(`run:${nestedRunId}`).map((message) => message.subject)
    ).not.toContain('Need nested coordinator after settle')
    expect(redirectWarnings(receipt)).toEqual([])
  })

  it('follows a live redirected parent to the Run it coordinates at commit', async () => {
    const parent = setupRunningWorker(SESSION_Y, SESSION_X)
    const child = setupRunningWorker(SESSION_CHILD, SESSION_Y, parent.dispatchId)
    const nestedRunId = idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { from: ADDRESS_Y, objective: 'Parent coordinator run B' },
            { sessionId: SESSION_Y }
          )
        )
      ).run
    )
    bindGate.started = false
    bindGate.wait = new Promise<void>((resolve) => {
      bindGate.release = resolve
    })
    const sendPromise = sendOmittingTo(
      { handle: child.handle, sessionId: SESSION_CHILD },
      'question',
      'Need nested coordinator after rebind'
    )
    await waitForBindGate()
    const reboundRunId = idOf(
      resultOf(
        await h.dispatch(
          orchestrationRequest(
            'orchestration.runCreate',
            { from: ADDRESS_Y, objective: 'Parent coordinator run C' },
            { sessionId: SESSION_Y }
          )
        )
      ).run
    )
    bindGate.release?.()
    bindGate.wait = null

    const receipt = resultOf(await sendPromise)
    expect(h.db.dispatches.getDispatchContextById(parent.dispatchId)?.status).toBe('dispatched')
    expect(sentToHandle(receipt)).toBe(`run:${reboundRunId}`)
    expect(
      h.db.inbox.getUnreadMessages(`run:${reboundRunId}`).map((message) => message.subject)
    ).toContain('Need nested coordinator after rebind')
    expect(
      h.db.inbox.getUnreadMessages(`run:${nestedRunId}`).map((message) => message.subject)
    ).not.toContain('Need nested coordinator after rebind')
    expect(
      h.db.inbox.getUnreadMessages(`run:${runId}`).map((message) => message.subject)
    ).not.toContain('Need nested coordinator after rebind')
    expect(redirectWarnings(receipt).map((warning) => warning.message)).toEqual([
      `dispatch:${parent.dispatchId} is assigned to a terminal that now coordinates Run ${reboundRunId}; queued for run:${reboundRunId}, the mailbox that terminal reads.`
    ])
  })
})
