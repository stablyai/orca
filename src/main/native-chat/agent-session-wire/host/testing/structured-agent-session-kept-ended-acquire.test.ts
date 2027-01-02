import { afterEach, expect, it } from 'vitest'
import { StructuredAgentSessionInputNotAdmitted } from '../../delivery/structured-agent-session-input-admission'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  KEPT_ENDED_GENERATION
} from './structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig

afterEach(() => rig.dispose())

// A kept agent that ended while Orca was closed is handed back once, to replay its output: the send
// waiting on it never reached it, so a fresh agent takes it exactly once, after that output.
it('hands a send queued on an ended kept agent to a fresh agent once, after its output', async () => {
  rig = await createQueuedMessageTestRig({ endedBeforeAcquire: true, restartable: true })
  const session = () => rig.host.collaboratorsForTests().sessions.get(SESSION)
  const dispatchedTo: (string | null | undefined)[] = []
  rig.dispatch.mockImplementation(async () => {
    dispatchedTo.push(session()?.child?.generation)
    return { state: 'admitted' as const }
  })
  const { id, result } = rig.send('after the restart')
  await result
  await eventually(() => expect(session()?.child?.phase).toBe('ready'))
  expect(session()?.child?.generation).toBe(KEPT_ENDED_GENERATION)
  const replayed = { provider: 'orca' as const, clientMessageId: 'replayed-output' }
  rig.providerEvents().appendLifecycleBatch!(
    'replayed-output',
    [
      {
        kind: 'item',
        identity: replayed,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'finished while closed' }]
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ],
    { lifecycle: true }
  )
  const { fence } = session()!.child!
  await rig.host.handleAdapterEvent({
    type: 'ended',
    sessionId: SESSION,
    cause: 'unexpected-exit',
    reason: 'kept agent had exited',
    fence,
    acquisitionGeneration: KEPT_ENDED_GENERATION,
    observedAt: HOST_TEST_NOW,
    endedBeforeAcquire: true
  })
  await eventually(async () => expect((await rig.submission(id))?.handedOverAt).toBeDefined())
  await eventually(() => expect(dispatchedTo).toEqual(['generation-1']))
  expect(rig.starts).toHaveBeenCalledTimes(2)
  expect((await rig.submission(id))?.rejection).toBeUndefined()
})

it('hands a send made while an exited agent drains its output to a fresh agent once', async () => {
  rig = await createQueuedMessageTestRig({ restartable: true })
  const child = () => rig.host.collaboratorsForTests().sessions.get(SESSION)?.child
  await rig.settleAccepted(await rig.workingSend(), 'one')
  const exited = child()!
  rig.providerEvents().observeRootExit!()
  const dispatchedTo: unknown[] = []
  rig.dispatch.mockImplementation(async () => {
    dispatchedTo.push(child())
    return { state: 'admitted' as const }
  })
  await rig.send('and then?').result
  await eventually(() =>
    expect(rig.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)).toBe(
      false
    )
  )
  expect(dispatchedTo).toEqual([])
  await rig.host.handleAdapterEvent({
    type: 'ended',
    sessionId: SESSION,
    cause: 'unexpected-exit',
    reason: 'agent exited',
    fence: exited.fence,
    acquisitionGeneration: exited.generation!,
    observedAt: HOST_TEST_NOW
  })
  await eventually(() => expect(dispatchedTo).toHaveLength(1))
  expect(dispatchedTo[0]).not.toBe(exited)
  expect(rig.starts).toHaveBeenCalledTimes(2)
})

it('keeps an outgrown kept agent that starts work of its own as a send is about to replace it', async () => {
  rig = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
  await rig.settleAccepted(await rig.workingSend(), 'one')
  await eventually(() =>
    expect(rig.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)).toBe(
      false
    )
  )
  const child = () => rig.host.collaboratorsForTests().sessions.get(SESSION)?.child
  const kept = child()
  let checks = 0
  // Its replay is acked while the send waits; its own turn opens after the last look at its work.
  rig.host.deps.adapter.keptLaunchOutgrown = async (_id, _outdated, owesWork) => {
    checks += 1
    if (await owesWork()) {
      return false
    }
    if (checks <= 2) {
      return 'pending'
    }
    if (checks === 4) {
      rig
        .providerEvents()
        .appendItem(
          { provider: 'claude', sessionId: 'kept', uuid: 'woke-itself' },
          { kind: 'turn', turnId: 'woke-itself', state: 'running' },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
    }
    return true
  }
  const admittedTo: unknown[] = []
  rig.dispatch.mockImplementation(async (input) => {
    const admission = await input.admitFreshInput!(
      () => ({ kind: 'write', send: () => Promise.resolve() }),
      input.signal,
      'steer'
    )
    if (admission.kind === 'acquire') {
      throw new StructuredAgentSessionInputNotAdmitted(undefined, admission.reason)
    }
    admittedTo.push(child())
    return { state: 'admitted' as const }
  })
  await rig.send('and then?').result
  await eventually(() => expect(admittedTo).toHaveLength(1))
  expect(admittedTo[0]).toBe(kept)
  expect(child()?.close).toBeUndefined()
  expect(rig.closeSession).not.toHaveBeenCalled()
  expect(rig.starts).toHaveBeenCalledTimes(1)
  expect(checks).toBeGreaterThanOrEqual(4)
})
