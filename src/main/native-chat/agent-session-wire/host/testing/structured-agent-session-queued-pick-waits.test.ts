import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestMessage
} from './structured-agent-session-host-test-data.test-fixture'
import { queuedImageReaderEvent } from '../../publication/history/agent-session-queued-image-reader'
import { childRecord } from '../../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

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

it('names a switch held by an open worker task only while background work runs, then sends the queue in order', async () => {
  let taskOpen = true
  let childWork: ReturnType<typeof childRecord>[] = []
  const hasOpenDispatch = vi.fn(() => taskOpen)
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      hasOpenDispatch,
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
  await current.settleAccepted(running, 'running')
  await queue('first', 'codex')
  await queue('second')
  await current.host.queued.refresh.andDeliver(SESSION)
  expect(await published()).toEqual([null, [expect.any(String), expect.any(String)]])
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
  await eventually(() => expect(latestNext).toEqual({ current: null, older: null }))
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
  const first = (await published())?.[1]?.[0]
  await eventually(() => expect(latestNext).toEqual({ current: first, older: first }))
  expect(await published()).toEqual([first, [first, expect.any(String)]])
  childWork = []
  current.host.publishChildWorkEvidence(SESSION, [
    { type: 'ended', observedAt: 2, handle, outcome: 'succeeded' }
  ])
  await eventually(() => expect(latestNext).toEqual({ current: null, older: null }))
  expect(current.dispatch).toHaveBeenCalledTimes(1)

  taskOpen = false
  current.host.queued.onWorkerTaskChanged(SESSION)
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
  await current.settleAccepted(current.dispatch.mock.calls[1]![0].clientMessageId, 'first')
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(3))
  const sent = current.dispatch.mock.calls.slice(1).map(([call]) => JSON.stringify(call))
  expect(sent[0]).toContain('first')
  expect(sent[1]).toContain('second')
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
})

it('keeps a send queued through a manual Send until the outdated Claude finishes its command', async () => {
  let newer = false
  const current = (rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    newerCliInstalled: async () => newer
  }))
  const opening = await current.workingSend()
  await current.settleAccepted(opening, 'opening')
  const session = current.host.collaboratorsForTests().sessions.get(SESSION)!
  const child = session.child!
  child.refusedModels = ['Opus 5.5']
  const handle = { idKind: 'task_id', id: 'command' } as const
  current.host.publishChildWorkEvidence(SESSION, [
    {
      type: 'live',
      observedAt: 1,
      child: { handle, kind: 'command', residency: 'background', state: 'working', stoppable: true }
    }
  ])
  const opus = { carried: { model: 'claude-opus-5-5' } }
  const unchanged = current.send('no newer Claude yet', 'queue-if-active', opus)
  expect(await unchanged.result).toMatchObject({
    value: { submission: { dispatchState: 'pending' } }
  })
  await eventually(() => expect(current.dispatch.mock.calls.length).toBe(2))
  await current.settleAccepted(unchanged.id, 'unchanged')
  expect(session.child).toBe(child)
  newer = true
  const { id, result } = current.send('after the command', 'queue-if-active', opus)
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  expect(await current.sendNow(id)).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'backgroundTasksRunning' } }
  })
  const other = current.send('on the running Claude', 'queue-if-active', {
    carried: { model: 'claude-sonnet-5-6' }
  })
  expect(await other.result).toMatchObject({ value: { submission: { dispatchState: 'pending' } } })
  await eventually(() => expect(current.dispatch.mock.calls.length).toBe(3))
  await current.settleAccepted(other.id, 'other')
  await current.host.queued.refresh.andDeliver(SESSION)
  expect(await current.handoff(id)).toBeUndefined()
  expect(session.child).toBe(child)
  current.host.publishChildWorkEvidence(SESSION, [
    { type: 'ended', observedAt: 2, handle, outcome: 'succeeded' }
  ])
  await eventually(async () => expect((await current.handoff(id))?.handedOverAt).toBeDefined())
  expect(session.child!.fence).toBeGreaterThan(child.fence)
})

it.each(['before admission', 'at delivery'])(
  'waits for kept Claude replay when an upgrade appears %s',
  async (when) => {
    const replay = Promise.withResolvers<void>()
    let pending = true
    let newer = when === 'before admission'
    const current = (rig = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      newerCliInstalled: async () => newer,
      wrapAdapter: (adapter) => ({
        ...adapter,
        pendingReplay: () => (pending ? replay.promise : undefined),
        keptLaunchOutgrown: async () => (pending ? false : undefined)
      })
    }))
    await current.settleAccepted(await current.workingSend(), 'opening')
    const { sessions, conversationDelivery } = current.host.collaboratorsForTests()
    const session = sessions.get(SESSION)!
    const child = session.child!
    child.refusedModels = ['Opus 5.5']
    const reads = session.journal.reads
    const read = reads.outgrownChild.bind(reads)
    const checks = vi.spyOn(reads, 'outgrownChild').mockImplementation((input) => {
      newer = true
      return read(input)
    })
    const retry = current.send('retry', 'queue-if-active', {
      carried: { model: 'claude-opus-5-5' }
    })
    expect(await retry.result).toMatchObject({ ok: true })
    if (when === 'at delivery') {
      await eventually(() => expect(checks).toHaveBeenCalled())
      await eventually(() => expect(conversationDelivery.loop.isRunning(SESSION)).toBe(false))
      expect(checks).toHaveBeenCalledTimes(1)
    }
    const other = current.send('other', 'queue-if-active', {
      carried: { model: 'claude-sonnet-5-6' }
    })
    expect(await other.result).toMatchObject({ ok: true })
    await eventually(() =>
      expect(current.dispatch.mock.calls[1]?.[0]).toMatchObject({
        body: { blocks: [{ text: 'other' }] },
        executionOptions: { model: 'claude-sonnet-5-6' }
      })
    )
    await current.settleAccepted(current.dispatch.mock.calls[1]![0].clientMessageId, 'other')
    expect(session.child).toBe(child)
    expect(current.dispatch.mock.calls.map(([call]) => call.clientMessageId)).not.toContain(
      retry.id
    )
    expect(await current.handoff(retry.id)).toBeUndefined()
    pending = false
    replay.resolve()
    await eventually(() => expect(session.child?.fence).toBeGreaterThan(child.fence))
    await eventually(() =>
      expect(current.dispatch.mock.calls.at(-1)?.[0]).toMatchObject({
        body: { blocks: [{ text: 'retry' }] },
        executionOptions: { model: 'claude-opus-5-5' }
      })
    )
  }
)

it('rejects the failed delivery and preserves the earlier held submission', async () => {
  rig = await createQueuedMessageTestRig()
  const { sessions, runtimeState, conversationDelivery } = rig.host.collaboratorsForTests()
  const { journal } = sessions.get(SESSION)!
  await rig.host.serialize(SESSION, async () => {
    journal.queuedMessages.heldSubmissions = ['held']
    for (const clientMessageId of ['held', 'next']) {
      const body = hostTestMessage(clientMessageId)
      await journal.write({
        kind: 'submission',
        input: {
          clientMessageId,
          body,
          fence: 1,
          origin: 'client',
          handoverRecorded: true,
          payloadFingerprint: agentSessionSendBodyFingerprint(SESSION, body)
        }
      })
    }
    vi.spyOn(runtimeState.deliveryOrder, 'beforeSend').mockImplementationOnce(() => {
      throw new Error('delivery failed')
    })
  })
  await conversationDelivery.loop.wake(SESSION)

  expect([
    (await journal.reads.submission('held'))?.dispatchState,
    (await journal.reads.submission('next'))?.dispatchState
  ]).toEqual(['pending', 'rejected'])
})
