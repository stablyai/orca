import { afterEach, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  installProviderRelayRoute,
  registerReattachableProviderRelayAgent,
  setProviderRelayRunPlacement
} from '../../../../provider-relay/app-provider-relays'
import { daemon, INSTANCE, relay } from './provider-relay-kept-run.test-fixture'
import {
  hostTestAttachParams,
  hostTestOperationId,
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  QUEUED_RIG_CALLER,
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

it('records no failed start when the ended kept agent closes while it opens', async () => {
  rig = await createQueuedMessageTestRig({
    endedBeforeAcquire: 'during-startup',
    restartable: true
  })
  const session = () => rig.host.collaboratorsForTests().sessions.get(SESSION)
  const { id, result } = rig.send('after the restart')
  await result
  await eventually(() => expect(session()?.child?.generation).toBe(KEPT_ENDED_GENERATION))
  // Its connection closed while it opened; the process exit follows.
  await rig.host.handleAdapterEvent({
    type: 'ended',
    sessionId: SESSION,
    cause: 'unexpected-exit',
    reason: 'kept agent had exited',
    fence: session()!.child!.fence,
    acquisitionGeneration: KEPT_ENDED_GENERATION,
    observedAt: HOST_TEST_NOW,
    startupUnanswered: true,
    endedBeforeAcquire: true
  })
  await eventually(async () => expect((await rig.submission(id))?.handedOverAt).toBeDefined())
  expect(rig.starts).toHaveBeenCalledTimes(2)
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(1))
  const page = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
  const rows = page.ok ? page.page.items.map((item) => item.body.kind) : []
  expect(rows).not.toContain('status')
})

it('parks an unanswered send when an exited relay keeps replaying the same tail', async () => {
  const relayId = 'ended-with-tail'
  const row = {
    ...relay(relayId, { code: 143, signal: null }),
    chatKey: SESSION,
    pid: 4242,
    nextSeq: 21,
    outputEnded: true as const
  }
  let retained = false
  const client = daemon(INSTANCE, () => (retained ? [row] : []))
  registerReattachableProviderRelayAgent(row.agent!, { provider: 'codex', opensEnded: true })
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [client],
    appVersion: 'test',
    idleStopMs: () => null
  })
  try {
    let attempts = 0
    rig = await createQueuedMessageTestRig({
      restartable: true,
      wrapAdapter: (adapter) => ({
        ...adapter,
        acquire: async (input) => {
          const acquired = await adapter.acquire(input)
          if (input.identity.sessionId !== SESSION || !retained) {
            return acquired
          }
          setProviderRelayRunPlacement(SESSION, {
            kind: 'relayed',
            relayId,
            daemon: { instance: INSTANCE, pid: 1, startedAtMs: 1 }
          })
          return { ...acquired, acquisitionGeneration: `replay-${++attempts}` }
        },
        endedBeforeAcquire: (_, generation) => generation.startsWith('replay-')
      })
    })
    const { sessions, conversationDelivery } = rig.host.collaboratorsForTests()
    const exit = async (replay: boolean) => {
      await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
      const child = sessions.get(SESSION)!.child!
      await rig.host.handleAdapterEvent({
        type: 'ended',
        sessionId: SESSION,
        cause: 'unexpected-exit',
        fence: child.fence,
        acquisitionGeneration: child.generation!,
        reason: 'exit 143',
        ...(replay ? { endedBeforeAcquire: true as const } : {}),
        observedAt: HOST_TEST_NOW
      })
      await eventually(() => expect(conversationDelivery.loop.isRunning(SESSION)).toBe(false))
    }
    await exit(false)
    retained = true
    const { id, result } = rig.send('waiting', undefined, { internal: true })
    await result
    await exit(true)
    await exit(true)
    expect(attempts).toBe(2)
    await conversationDelivery.loop.wake(SESSION)
    expect(attempts).toBe(2)
    expect(sessions.get(SESSION)?.child).toBeNull()
    const pending = await rig.submission(id)
    expect(pending?.dispatchState).toBe('pending')
    expect(pending?.handedOverAt).toBeUndefined()
    expect(pending?.rejection).toBeUndefined()
    expect(rig.dispatch).not.toHaveBeenCalled()
    const other = 'independent-chat'
    await rig.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(null, {
        envelope: {
          sessionId: other,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        }
      })
    )
    const peer = rig.send('independent', undefined, { sessionId: other })
    await peer.result
    await eventually(async () =>
      expect((await rig.submission(peer.id, other))?.handedOverAt).toBeDefined()
    )
    const delivered = () => rig.dispatch.mock.calls.map(([input]) => input.clientMessageId)
    await eventually(() => expect(delivered()).toEqual([peer.id]))
    row.ackedSeq++
    await conversationDelivery.loop.wake(SESSION)
    expect(attempts).toBe(3)
    retained = false
    await exit(true)
    await eventually(async () => expect((await rig.submission(id))?.handedOverAt).toBeDefined())
    await eventually(() => expect(delivered()).toEqual([peer.id, id]))
    await conversationDelivery.loop.wake(SESSION)
    expect(delivered()).toEqual([peer.id, id])
  } finally {
    installProviderRelayRoute(null)
  }
})
