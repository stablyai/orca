import { jsonObject } from '../../../../../shared/json-stream/json-value-property'
import { Socket } from 'node:net'
import { watchRelayProgress } from '../../../../daemon/provider-relay/provider-relay-progress-watch'
import type { ProviderRelay } from '../../../../daemon/provider-relay/provider-relay'
import { AgentSessionAcquisitionExitProvenError } from '../../acquisition/structured-agent-session-acquisition-errors'
import { afterEach, expect, it, vi } from 'vitest'
import {
  installProviderRelayRoute,
  registerReattachableProviderRelayAgent,
  setProviderRelayRunPlacement
} from '../../../../provider-relay/app-provider-relays'
import { daemon, INSTANCE, relay } from './provider-relay-kept-run.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  await rig?.dispose()
  installProviderRelayRoute(null)
})

it.each([
  'none',
  'before-publish',
  'parked-recovery',
  'lease-release',
  'withdraw-before-watch'
] as const)(
  'retains one send across replay and advancement (transient acquisition failure: %s)',
  async (transient) => {
    let retained = false
    let acquisitions = 0
    let cursorAvailable = true
    let recoveringFromPark = false
    let withdraw: (() => Promise<void>) | undefined
    const tail = {
      ...relay('exited-tail', { code: 143, signal: null }),
      chatKey: SESSION,
      nextSeq: 30,
      outputEnded: true as const
    }
    const client = daemon(INSTANCE, () => (retained ? [tail] : []))
    const events = new Set<(event: unknown) => void>()
    const disconnects = new Set<(explicit: boolean) => void>()
    const controlSocket = new Socket()
    const streamSocket = new Socket()
    const request = client.request.bind(client)
    const identity = client.getDaemonIdentity()!
    client.getDaemonIdentity = () => ({ ...identity, providerRelayProgress: true })
    client.getAuthenticatedConnectionGeneration = () => 1
    client.onEvent = (listener) => {
      events.add(listener)
      return () => {
        events.delete(listener)
      }
    }
    client.onConnectionClosed = (listener) => {
      disconnects.add(listener)
      return () => {
        disconnects.delete(listener)
      }
    }
    // No transport simulation of progress: daemon's one-shot registry sends the actual event.
    streamSocket.write = (data) => {
      const event: unknown = JSON.parse(String(data))
      for (const listener of events) {
        listener(event)
      }
      return true
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the progress registry reads only info/stdoutEnded and installs progressChanged.
    const watched = { info: () => tail, stdoutEnded: true } as unknown as ProviderRelay
    const relays = new Map([[tail.relayId, watched]])
    client.request = async <T>(
      type: string,
      payload: unknown,
      timeoutMs?: number,
      signal?: AbortSignal
    ): Promise<T> => {
      if (type === 'relayList' && withdraw) {
        const run = withdraw
        withdraw = undefined
        await run()
      }
      if (type === 'relayWatch') {
        watchRelayProgress(
          relays,
          { clientId: 'fixture', controlSocket, streamSocket, authenticatedPairEstablished: true },
          jsonObject(payload) ?? {}
        )
        return request<T>(type, payload, timeoutMs, signal)
      }
      return request<T>(type, payload, timeoutMs, signal)
    }
    registerReattachableProviderRelayAgent(tail.agent!, { provider: 'codex', opensEnded: true })
    installProviderRelayRoute({
      current: async () => client,
      all: async () => (cursorAvailable ? [client] : []),
      appVersion: 'test',
      idleStopMs: () => null
    })
    rig = await createQueuedMessageTestRig({
      restartable: true,
      wrapAdapter: (adapter) => ({
        ...adapter,
        acquire: async (input) => {
          if (recoveringFromPark) {
            recoveringFromPark = false
            cursorAvailable = true
          }
          const child = await adapter.acquire(input)
          if (!retained || input.identity.sessionId !== SESSION) {
            return child
          }
          setProviderRelayRunPlacement(SESSION, {
            kind: 'relayed',
            relayId: tail.relayId,
            daemon: { instance: INSTANCE, pid: 1, startedAtMs: 1 }
          })
          return { ...child, acquisitionGeneration: `replay-${++acquisitions}` }
        },
        endedBeforeAcquire: (_id, generation) => generation.startsWith('replay-')
      })
    })
    const { sessions, conversationDelivery } = rig.host.collaboratorsForTests()
    const exit = async (replay: boolean) => {
      await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
      const child = sessions.get(SESSION)!.child!
      await rig!.host.handleAdapterEvent({
        type: 'ended',
        sessionId: SESSION,
        cause: 'unexpected-exit',
        reason: 'synthetic retained exit',
        fence: child.fence,
        acquisitionGeneration: child.generation!,
        observedAt: HOST_TEST_NOW,
        ...(replay ? { endedBeforeAcquire: true as const } : {})
      })
      await eventually(() => expect(conversationDelivery.loop.isRunning(SESSION)).toBe(false))
    }
    await exit(false)
    retained = true
    const queued = rig.send('waiting for replay', undefined, { internal: true })
    await queued.result
    await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
    if (transient === 'before-publish') {
      rig.failNextStart(
        new AgentSessionAcquisitionExitProvenError(
          Object.assign(new Error('temporary launch pressure'), { code: 'EAGAIN' })
        )
      )
    }
    await exit(true)
    let blockRelease = transient === 'lease-release'
    const update = rig.store.updateRecord.bind(rig.store)
    const release = vi.spyOn(rig.store, 'updateRecord').mockImplementation((id, transition) => {
      if (blockRelease && transition.kind === 'release-surface') {
        throw new Error('synthetic persistence unavailable')
      }
      return update(id, transition)
    })
    if (transient === 'withdraw-before-watch') {
      withdraw = () => rig!.settleRejected(queued.id, 'synthetic queued withdrawal')
    }
    await exit(true)
    if (transient === 'withdraw-before-watch') {
      expect((await rig.submission(queued.id))?.dispatchState).toBe('rejected')
      expect(acquisitions).toBe(2)
      expect(watched.progressChanged).toBeUndefined()
      expect(disconnects.size).toBe(0)
      controlSocket.destroy()
      streamSocket.destroy()
      return
    }
    if (blockRelease) {
      expect(rig.store.getRecord(SESSION)?.lease.claimStatus).toBe('live')
      blockRelease = false
    }
    expect(acquisitions).toBe(2)
    await conversationDelivery.loop.wake(SESSION)
    expect(acquisitions).toBe(2)
    expect(rig.store.getRecord(SESSION)?.lease.claimStatus).toBe('released')
    release.mockRestore()
    expect(sessions.get(SESSION)?.child).toBeNull()
    expect(await rig.submission(queued.id)).toMatchObject({ dispatchState: 'pending' })
    expect((await rig.submission(queued.id))?.rejection).toBeUndefined()

    const peer = 'unaffected-chat'
    await rig.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(null, {
        envelope: {
          sessionId: peer,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        }
      })
    )
    const other = rig.send('unaffected', undefined, { sessionId: peer })
    await other.result
    await eventually(async () =>
      expect((await rig!.submission(other.id, peer))?.handedOverAt).toBeDefined()
    )
    const delivered = () => rig!.dispatch.mock.calls.map(([input]) => input.clientMessageId)
    expect(delivered()).toEqual([other.id])

    let recovered = 0
    if (transient === 'parked-recovery') {
      const ending = sessions.get(SESSION)!.lastEndedChild
      cursorAvailable = false
      recoveringFromPark = true
      rig.failNextStart(
        new AgentSessionAcquisitionExitProvenError(
          Object.assign(new Error('temporary launch pressure'), { code: 'EAGAIN' })
        )
      )
      for (const disconnected of disconnects) {
        disconnected(false)
      }
      await eventually(() => expect(recoveringFromPark).toBe(false))
      expect(sessions.get(SESSION)!.lastEndedChild).toBe(ending)
      await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
      expect(acquisitions).toBe(3)
      await exit(true)
      expect(acquisitions).toBe(3)
      recovered = 1
    }

    tail.ackedSeq++
    watched.progressChanged?.()
    await eventually(() => expect(acquisitions).toBe(3 + recovered))
    await exit(true)
    expect(acquisitions).toBe(3 + recovered)
    tail.nextSeq++
    watched.progressChanged?.()
    await eventually(() => expect(acquisitions).toBe(4 + recovered))
    await exit(true)
    expect(acquisitions).toBe(4 + recovered)
    retained = false
    relays.delete(tail.relayId)
    watched.progressChanged?.()
    await eventually(async () =>
      expect((await rig!.submission(queued.id))?.handedOverAt).toBeDefined()
    )
    await eventually(() => expect(delivered()).toEqual([other.id, queued.id]))
    await conversationDelivery.loop.wake(SESSION)
    expect(delivered()).toEqual([other.id, queued.id])
    expect(watched.progressChanged).toBeUndefined()
    expect(events.size).toBe(1)
    expect(disconnects.size).toBe(0)
    controlSocket.destroy()
    streamSocket.destroy()
  }
)
