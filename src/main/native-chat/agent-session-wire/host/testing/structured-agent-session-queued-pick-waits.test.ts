import { afterEach, expect, it, vi } from 'vitest'
import { QUEUE_BATCH_BLOCK_COPY } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { queuedImageReaderEvent } from '../../publication/history/agent-session-queued-image-reader'
import { childRecord } from '../../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { batchRequest, openBatchTurn } from './structured-agent-session-queue-batch.test-fixture'

vi.mock(
  '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

it('keeps a claimed pick on the card a restart returns its send to', async () => {
  const resolveSwitchAccountHome = vi.fn(() => new Promise<typeof codexHome>(() => {}))
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    hostDeps: { isProviderSwitchReleased: () => true, resolveSwitchAccountHome }
  })
  const current = rig
  const running = await current.workingSend()
  const picked = current.send('On Codex', 'queue-if-active', {
    targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
  })
  expect(await picked.result).toMatchObject({ ok: true })
  await current.settleAccepted(running, 'running')
  // Claimed, its account still resolving, when the host dies.
  await eventually(() => expect(resolveSwitchAccountHome).toHaveBeenCalled())
  await current.crashRestartHostFromDisk()

  await eventually(async () => {
    // The history read opens the restarted chat; its card is the original one, back to waiting.
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    const id = page.ok ? page.page.queuedMessages?.[0]?.messageId : undefined
    const journal = current.host.collaboratorsForTests().sessions.get(SESSION)?.journal
    expect(id && (await journal?.queuedMessages.get(id))).toMatchObject({
      state: 'waiting',
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    })
  })
})

it('holds a queued switch with an open worker task only while background work runs, then sends the queue in order', async () => {
  let childWork: ReturnType<typeof childRecord>[] = []
  const hasOpenDispatch = vi.fn(() => true)
  const readOpenWorkerTaskHandoff = vi.fn(
    () => '[Open worker task carried over to you in this chat.]'
  )
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      hasOpenDispatch,
      readOpenWorkerTaskHandoff,
      statusSink: {
        publish: () => {},
        forget: () => {},
        readChildWork: () => childWork,
        readChildWorkHandles: () => new Set(childWork.map((child) => child.id))
      },
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => codexHome
    }
  })
  const current = rig
  const queue = async (text: string, agent?: 'codex') => {
    const { result } = current.send(
      text,
      'queue-if-active',
      agent ? { targetSelection: { agent } } : {}
    )
    expect(await result).toMatchObject({ ok: true, value: { queued: {} } })
  }
  const published = async () => {
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    return page.ok
      ? [page.page.nextQueuedMessageId, page.page.queuedMessages?.map((card) => card.messageId)]
      : null
  }
  const running = await current.workingSend()
  const handle = { idKind: 'task_id', id: 'bg-1' } as const
  childWork = [childRecord({ id: 'bg-1', kind: 'command', providerId: 'bg-1', stoppable: true })]
  current.host.publishChildWorkEvidence(SESSION, [
    {
      type: 'live',
      observedAt: 1,
      child: {
        handle,
        kind: 'command',
        residency: 'background',
        state: 'working',
        stoppable: true
      }
    }
  ])
  await queue('first', 'codex')
  await queue('second')
  await current.settleAccepted(running, 'running')
  await current.host.queued.refresh.andDeliver(SESSION)
  const first = (await published())?.[1]?.[0]
  expect(first).toEqual(expect.any(String))
  expect(await published()).toEqual([first, [first, expect.any(String)]])
  expect(current.dispatch).toHaveBeenCalledTimes(1)

  const latestNext: Record<string, string | null | undefined> = {}
  const subscribe = (id: string, reader: { projectJournalEvent?: typeof queuedImageReaderEvent }) =>
    current.host.subscribe({
      id,
      sessionId: SESSION,
      ...reader,
      emit: (event) => {
        const next = 'page' in event ? event.page.nextQueuedMessageId : undefined
        const sent = 'nextQueuedMessageId' in event ? event.nextQueuedMessageId : next
        if (sent !== undefined) {
          latestNext[id] = sent
        }
      }
    })
  await subscribe('current', {})
  await subscribe('older', { projectJournalEvent: queuedImageReaderEvent })
  await eventually(() => expect(latestNext).toEqual({ current: first, older: first }))

  // Ending background work unblocks the switch immediately even though the worker task stays open.
  childWork = []
  current.host.publishChildWorkEvidence(SESSION, [
    { type: 'ended', observedAt: 2, handle, outcome: 'succeeded' }
  ])
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
  await current.settleAccepted(current.dispatch.mock.calls[1]![0].clientMessageId, 'first')
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(3))
  const sent = current.dispatch.mock.calls.slice(1).map(([call]) => JSON.stringify(call))
  expect(sent[0]).toContain('first')
  expect(sent[0]).toContain('Open worker task carried over to you in this chat.')
  expect(sent[1]).toContain('second')
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(hasOpenDispatch()).toBe(true)
  expect(readOpenWorkerTaskHandoff).toHaveBeenCalled()
})

it('holds a saved-agent switch behind an open worker task, names it next only while background work runs, and wakes it once the task ends', async () => {
  const ROOM_SESSION = 'bot-group-member-worker'
  let taskOpen = true
  let savedAgent: 'codex' | undefined
  let childWork: ReturnType<typeof childRecord>[] = []
  rig = await createQueuedMessageTestRig({
    sessionId: ROOM_SESSION,
    agent: 'claude',
    restartable: true,
    hostDeps: {
      hasOpenDispatch: () => taskOpen,
      resolveDefaultTargetSelection: (record) =>
        savedAgent && record.provider !== savedAgent ? { agent: savedAgent } : undefined,
      statusSink: {
        publish: () => {},
        forget: () => {},
        readChildWork: () => childWork,
        readChildWorkHandles: () => new Set(childWork.map((child) => child.id))
      },
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => codexHome
    }
  })
  const current = rig
  const published = async () => {
    const page = await current.host.history({ sessionId: ROOM_SESSION, direction: 'tail' })
    return page.ok
      ? [page.page.nextQueuedMessageId, page.page.queuedMessages?.map((card) => card.messageId)]
      : null
  }
  const running = await current.workingSend()
  await current.settleAccepted(running, 'running')
  savedAgent = 'codex'

  // Unpicked room post follows the saved agent, so the open task queues and holds it.
  expect(await current.send('Follow saved agent').result).toMatchObject({
    ok: true,
    value: { queued: {} }
  })
  await current.host.queued.refresh.andDeliver(ROOM_SESSION)
  expect(await published()).toEqual([null, [expect.any(String)]])
  expect(current.dispatch).toHaveBeenCalledTimes(1)
  expect(current.store.getRecord(ROOM_SESSION)?.provider).toBe('claude')

  const latestNext: Record<string, string | null | undefined> = {}
  const subscribe = (id: string, reader: { projectJournalEvent?: typeof queuedImageReaderEvent }) =>
    current.host.subscribe({
      id,
      sessionId: ROOM_SESSION,
      ...reader,
      emit: (event) => {
        const next = 'page' in event ? event.page.nextQueuedMessageId : undefined
        const sent = 'nextQueuedMessageId' in event ? event.nextQueuedMessageId : next
        if (sent !== undefined) {
          latestNext[id] = sent
        }
      }
    })
  await subscribe('current', {})
  await subscribe('older', { projectJournalEvent: queuedImageReaderEvent })
  await eventually(() => expect(latestNext).toEqual({ current: null, older: null }))

  const handle = { idKind: 'task_id', id: 'bg-saved' } as const
  childWork = [
    childRecord({ id: 'bg-saved', kind: 'command', providerId: 'bg-saved', stoppable: true })
  ]
  current.host.publishChildWorkEvidence(ROOM_SESSION, [
    {
      type: 'live',
      observedAt: 1,
      child: {
        handle,
        kind: 'command',
        residency: 'background',
        state: 'working',
        stoppable: true
      }
    }
  ])
  const first = (await published())?.[1]?.[0]
  await eventually(() => expect(latestNext).toEqual({ current: first, older: first }))
  expect(await published()).toEqual([first, [first]])

  childWork = []
  current.host.publishChildWorkEvidence(ROOM_SESSION, [
    { type: 'ended', observedAt: 2, handle, outcome: 'succeeded' }
  ])
  await eventually(() => expect(latestNext).toEqual({ current: null, older: null }))
  expect(current.dispatch).toHaveBeenCalledTimes(1)
  expect(current.store.getRecord(ROOM_SESSION)?.provider).toBe('claude')

  taskOpen = false
  current.host.queued.onWorkerTaskChanged(ROOM_SESSION)
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
  expect(current.store.getRecord(ROOM_SESSION)?.provider).toBe('codex')
  expect(JSON.stringify(current.dispatch.mock.calls[1]![0])).toContain('Follow saved agent')
})

it('refuses sendNow and sendAll for unstaged saved-agent cards while a worker task is open or a turn runs, checks device access, and wakes once the task ends', async () => {
  let taskOpen = true
  let savedAgent: 'codex' | undefined
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      hasOpenDispatch: () => taskOpen,
      resolveDefaultTargetSelection: (record) =>
        savedAgent && record.provider !== savedAgent ? { agent: savedAgent } : undefined,
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => codexHome
    }
  })
  const current = rig
  const finishTurn = await openBatchTurn(current, 'running-turn')
  savedAgent = 'codex'

  const firstSend = await current.send('Saved first', 'queue-if-active').result
  const secondSend = await current.send('Saved second', 'queue-if-active').result
  if (
    !firstSend.ok ||
    !('queued' in firstSend.value) ||
    !secondSend.ok ||
    !('queued' in secondSend.value)
  ) {
    throw new Error('expected saved-agent messages to queue')
  }
  const firstId = firstSend.value.queued.messageId
  const secondId = secondSend.value.queued.messageId
  expect(current.store.getRecord(SESSION)?.stagedTargetSelection).toBeUndefined()
  expect((await current.journal().queuedMessages.get(firstId))?.targetSelection).toBeUndefined()

  const before = current.dispatch.mock.calls.length
  expect(await current.sendNow(firstId)).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      details: { reason: 'workerTaskOpen' }
    }
  })
  expect(current.dispatch).toHaveBeenCalledTimes(before)
  expect(await current.journal().queuedMessages.get(firstId)).toMatchObject({ state: 'waiting' })

  const livePage = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!livePage.ok || !livePage.page.queuedMessages || livePage.page.queuedMessages.length !== 2) {
    throw new Error('expected two queued saved-agent cards during running turn')
  }
  const liveBatch = {
    revision: livePage.page.queuedMessages[0]!.batchRevision!,
    messageIds: [firstId, secondId],
    liveTurnId: 'running-turn'
  }
  expect(await batchRequest(current, liveBatch)()).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      message: QUEUE_BATCH_BLOCK_COPY.settings
    }
  })
  expect(current.dispatch).toHaveBeenCalledTimes(before)

  await finishTurn('success')
  await current.host.queued.refresh.andDeliver(SESSION)
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  expect(current.dispatch).toHaveBeenCalledTimes(before)

  // Idle sendNow and sendAll must refuse with workerTaskOpen instead of stranding pending sends.
  expect(await current.sendNow(firstId)).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      details: { reason: 'workerTaskOpen' }
    }
  })
  const idlePage = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!idlePage.ok || !idlePage.page.queuedMessages || idlePage.page.queuedMessages.length !== 2) {
    throw new Error('expected two waiting saved-agent cards while idle')
  }
  const idleBatch = {
    revision: idlePage.page.queuedMessages[0]!.batchRevision!,
    messageIds: [firstId, secondId]
  }
  expect(await batchRequest(current, idleBatch)()).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      details: { reason: 'workerTaskOpen' }
    }
  })
  expect(await current.journal().queuedMessages.get(firstId)).toMatchObject({ state: 'waiting' })
  expect(await current.journal().queuedMessages.get(secondId)).toMatchObject({ state: 'waiting' })
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  expect(current.dispatch).toHaveBeenCalledTimes(before)

  // Device capability check also applies to the resolved saved target agent.
  expect(
    await current.host.queued.queuedMessageSend(
      { ...QUEUED_RIG_CALLER, readsAgent: (agent) => agent !== 'codex' },
      {
        envelope: current.envelope(
          { messageId: firstId },
          'agentSession.queuedMessageSend',
          hostTestOperationId()
        ),
        messageId: firstId
      }
    )
  ).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      message: "This device can't use Codex. Send this message from a device that can."
    }
  })

  taskOpen = false
  current.host.queued.onWorkerTaskChanged(SESSION)
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(before + 1))
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(JSON.stringify(current.dispatch.mock.calls[before]![0])).toContain('Saved first')
})
