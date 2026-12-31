import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ProviderRelayInfo } from '../../../../daemon/protocol/daemon-provider-relay-protocol'
import {
  installProviderRelayRoute,
  registerReattachableProviderRelayAgent,
  setProviderRelayRunPlacement
} from '../../../../provider-relay/app-provider-relays'
import { forgetListedProviderRelayChat } from '../../../../provider-relay/provider-relay-launch-inventory'
import * as attribution from '../../../../runtime/agent-session/records/agent-session-runtime-attribution'
import { closeStructuredAgentSessionChild } from '../../../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { structuredSessionCloseSettled } from '../../../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { readTestJournalSnapshot } from '../../../agent-session-journal/chat-reads/journal-observation.test-support'
import { setStructuredAgentSessionHost } from '../structured-agent-session-registry'
import { forgetOwedAgentStop } from '../../termination/structured-agent-session-owed-agent-stop'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { INSTANCE, daemon, relay } from './provider-relay-kept-run.test-fixture'

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  setStructuredAgentSessionHost(null)
  installProviderRelayRoute(null)
  forgetListedProviderRelayChat(SESSION)
  forgetOwedAgentStop(SESSION)
  await rig?.dispose()
  rig = undefined
})

async function turnState(current: QueuedMessageTestRig) {
  const { items } = await readTestJournalSnapshot(current.journal())
  return items.flatMap(({ body }) => (body.kind === 'turn' ? [body.state] : []))
}

it('settles the turn of a reopened chat whose unanswered close still ended its agent', async () => {
  registerReattachableProviderRelayAgent('codex-test', { provider: 'codex' })
  const current = await createQueuedMessageTestRig({
    restartable: true,
    probeOwner: async () => ({ outcome: 'identity-matched', matchedOn: ['spawn-token'] }),
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        setProviderRelayRunPlacement(input.identity.sessionId, {
          kind: 'relayed',
          relayId: 'r-1',
          daemon: { instance: INSTANCE, pid: process.pid, startedAtMs: 1 }
        })
        return adapter.acquire(input)
      }
    })
  })
  rig = current
  const sent = await current.workingSend()
  current.providerEvents().appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'cut-turn', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'cut-turn',
      userItemId: agentJournalSubmissionKey(sent),
      state: 'running',
      startedAt: HOST_TEST_NOW
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await current.store.setSessionTabVisibility(SESSION, true)

  let listed: ProviderRelayInfo[] = [{ ...relay('r-1'), chatKey: SESSION }]
  let silent = false
  const client = daemon(INSTANCE, () => listed)
  const answer = client.request.bind(client)
  const requests = vi.spyOn(client, 'request').mockImplementation((type, ...rest) => {
    if (silent && type === 'relayClose') {
      return Promise.reject(new Error('relayClose timed out'))
    }
    if (silent && type === 'relayList') {
      // Back for the close's last check, while the agent is still ending.
      silent = false
      return Promise.reject(new Error('relayList timed out'))
    }
    return answer(type, ...rest)
  })
  installProviderRelayRoute({
    current: async () => null,
    all: async () => [client],
    appVersion: 'test',
    idleStopMs: () => null
  })
  vi.spyOn(attribution, 'agentSessionRuntimeIncarnation').mockReturnValue('next-run')
  await current.crashRestartHostFromDisk()
  await current.host.conversation(SESSION)
  expect(await turnState(current)).toEqual(['running'])

  // The second round: a close after a reopen reports its own failure, not the first close's.
  for (let round = 0; round < 2; round += 1) {
    await current.store.setSessionTabVisibility(SESSION, false)
    silent = true
    await expect(current.host.close(SESSION, 'user-close')).rejects.toThrow('stop-provider-child')
    await current.store.setSessionTabVisibility(SESSION, true)
    requests.mockClear()
    client.connectedListeners.each((hello) => hello())
    // The chat's own check and the remembered stop's look.
    await eventually(() => expect(requests).toHaveBeenCalledTimes(2))
    expect(await turnState(current)).toEqual(['running'])
  }
  listed = []
  client.connectedListeners.each((hello) => hello())

  await eventually(async () => expect(await turnState(current)).toEqual(['interrupted']))
})

it('ends an unlisted kept chat when its daemon answers and fails closed for worker-stop', async () => {
  registerReattachableProviderRelayAgent('codex-test', { provider: 'codex' })
  const instance = 'daemon-start-unlisted'
  const current = await createQueuedMessageTestRig({
    restartable: true,
    acquiredProcess: { pid: process.pid, processStartTimeMs: null },
    probeOwner: async () => ({ outcome: 'identity-matched', matchedOn: ['spawn-token'] }),
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        setProviderRelayRunPlacement(input.identity.sessionId, {
          kind: 'relayed',
          relayId: 'r-unlisted',
          daemon: { instance, pid: process.pid, startedAtMs: 1 }
        })
        return adapter.acquire(input)
      }
    })
  })
  rig = current
  const sent = await current.workingSend()
  current.providerEvents().appendItem(
    { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'unlisted-turn', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'unlisted-turn',
      userItemId: agentJournalSubmissionKey(sent),
      state: 'running',
      startedAt: HOST_TEST_NOW
    },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await current.store.setSessionTabVisibility(SESSION, true)

  let silent = true
  let listed: ProviderRelayInfo[] = [{ ...relay('r-unlisted'), chatKey: SESSION }]
  let holdList: { arrived: () => void; release: () => void } | undefined
  const client = daemon(instance, () => listed)
  const answer = client.request.bind(client)
  const closeAttempts: string[] = []
  const closed: string[] = []
  vi.spyOn(client, 'request').mockImplementation((type, payload, ...rest) => {
    if (type === 'relayList' && holdList) {
      const gate = holdList
      holdList = undefined
      gate.arrived()
      return new Promise((resolve) => {
        gate.release = () => resolve(answer(type, payload, ...rest))
      })
    }
    const relayId =
      typeof payload === 'object' &&
      payload !== null &&
      'relayId' in payload &&
      typeof payload.relayId === 'string'
        ? payload.relayId
        : undefined
    if (type === 'relayClose' && relayId) {
      closeAttempts.push(relayId)
    }
    if (silent && (type === 'relayClose' || type === 'relayList')) {
      return Promise.reject(new Error(`${type} timed out`))
    }
    if (type === 'relayClose') {
      if (relayId) {
        closed.push(relayId)
        listed = listed.filter((item) => item.relayId !== relayId)
      }
      return Promise.resolve({ closed: true })
    }
    return answer(type, payload, ...rest)
  })
  installProviderRelayRoute({
    current: async () => null,
    all: async () => [client],
    appVersion: 'test',
    idleStopMs: () => null
  })
  vi.spyOn(attribution, 'agentSessionRuntimeIncarnation').mockReturnValue('next-run')
  await current.crashRestartHostFromDisk()
  await current.store.backfillBackgroundSessions(() => false)
  setStructuredAgentSessionHost(current.host)

  // Programmatic worker-stop fails closed on both first and repeat attempts while unlisted and silent.
  const workerStop = await closeStructuredAgentSessionChild(SESSION, { evictedBy: 'worker-stop' })
  expect(workerStop).toMatchObject({ stopped: false, closeAttempted: true })
  expect(structuredSessionCloseSettled(SESSION)).toBe(false)
  const repeatStop = await closeStructuredAgentSessionChild(SESSION, { evictedBy: 'worker-stop' })
  expect(repeatStop).toMatchObject({ stopped: false, closeAttempted: true })
  forgetOwedAgentStop(SESSION)

  // Reopening while the first close's liveness probe is in flight never kills the agent.
  let probeArrived!: () => void
  const probePending = new Promise<void>((resolve) => {
    probeArrived = resolve
  })
  const gate = { arrived: probeArrived, release: () => {} }
  holdList = gate
  await current.store.setSessionTabVisibility(SESSION, false)
  const cancelledClose = current.host.close(SESSION, 'user-close')
  await probePending
  await current.store.setSessionTabVisibility(SESSION, true)
  gate.release()
  await cancelledClose
  expect(closeAttempts).toEqual([])
  expect(closed).toEqual([])
  expect(listed).toHaveLength(1)

  // A user-close while the tab is still visible still tries to stop the kept agent (as on main).
  await expect(current.host.close(SESSION, 'user-close')).rejects.toThrow('stop-provider-child')
  expect(closeAttempts).toEqual(['r-unlisted'])
  forgetOwedAgentStop(SESSION)

  // A listed kept agent of a closed chat evicted while silent is remembered for retry (as on main).
  await current.store.setSessionTabVisibility(SESSION, false)
  await expect(current.host.close(SESSION, 'evict')).rejects.toThrow('stop-provider-child')
  await current.host.close(SESSION, 'evict')
  forgetOwedAgentStop(SESSION)
  forgetListedProviderRelayChat(SESSION)

  // User close while unlisted and silent remembers the stop and ends the agent when the daemon answers.
  await expect(current.host.close(SESSION, 'user-close')).rejects.toThrow('stop-provider-child')
  silent = false
  client.connectedListeners.each((hello) => hello())

  await eventually(() => {
    expect(closed).toEqual(['r-unlisted'])
    expect(listed).toEqual([])
  })
  await current.host.conversation(SESSION)
  expect(await turnState(current)).toEqual(['interrupted'])
})
