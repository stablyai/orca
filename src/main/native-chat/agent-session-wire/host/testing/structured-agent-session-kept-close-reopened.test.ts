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
import { invalidateProviderRelayLookup } from '../../../../provider-relay/provider-relay-targeted-lookup'
import * as attribution from '../../../../runtime/agent-session/records/agent-session-runtime-attribution'
import { releaseStoredAgentSessionOwnerAfterSurfaceClose } from '../../../../runtime/agent-session/ownership/agent-session-surface-release-transition'
import { closeStructuredAgentSessionChild } from '../../../../runtime/agent-session/lifecycle/structured-agent-session-close'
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
  invalidateProviderRelayLookup(INSTANCE)
  forgetOwedAgentStop(SESSION)
  await rig?.dispose()
  rig = undefined
})

async function turnState(current: QueuedMessageTestRig) {
  const { items } = await readTestJournalSnapshot(current.journal())
  return items.flatMap(({ body }) => (body.kind === 'turn' ? [body.state] : []))
}

/** A visible chat whose turn runs under a daemon's relay, before Orca restarts. */
async function relayedWorkingChat(relayId: string) {
  registerReattachableProviderRelayAgent('codex-test', { provider: 'codex' })
  const current = await createQueuedMessageTestRig({
    restartable: true,
    acquiredProcess: { pid: process.pid, processStartTimeMs: null },
    probeOwner: async () => ({ outcome: 'identity-matched', matchedOn: ['spawn-token'] }),
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        setProviderRelayRunPlacement(input.identity.sessionId, {
          kind: 'relayed',
          relayId,
          daemon: { instance: INSTANCE, pid: process.pid, startedAtMs: 1 }
        })
        return adapter.acquire(input)
      }
    })
  })
  rig = current
  const sent = await current.workingSend()
  await current.settleAccepted(sent, 'cut')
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
  return current
}

async function restartUnder(current: QueuedMessageTestRig, client: ReturnType<typeof daemon>) {
  installProviderRelayRoute({
    current: async () => null,
    all: async () => [client],
    appVersion: 'test',
    idleStopMs: () => null
  })
  vi.spyOn(attribution, 'agentSessionRuntimeIncarnation').mockReturnValue('next-run')
  await current.crashRestartHostFromDisk()
}

it('settles the turn of a reopened chat whose unanswered close still ended its agent', async () => {
  const current = await relayedWorkingChat('r-1')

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
  await restartUnder(current, client)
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

/** Orca restarted before the daemon listed the chat's agent; `daemonState` says how it answers. */
async function unlistedKeptChat(connectionLost = false, relayId = 'r-unlisted') {
  const current = await relayedWorkingChat(relayId)
  if (connectionLost) {
    await releaseStoredAgentSessionOwnerAfterSurfaceClose(current.store, {
      sessionId: SESSION,
      expectedFence: current.store.getRecord(SESSION)!.lease.runtimeFence,
      now: HOST_TEST_NOW,
      outcomeLost: true
    })
  }
  const listed: ProviderRelayInfo[] = [{ ...relay(relayId), chatKey: SESSION }]
  const daemonState = {
    silent: true,
    listed,
    beforeList: async (): Promise<void> => {},
    beforeClose: async (): Promise<void> => {}
  }
  const client = daemon(INSTANCE, () => daemonState.listed)
  const answer = client.request.bind(client)
  const closeRequests: string[] = []
  vi.spyOn(client, 'request').mockImplementation(async (type, ...rest) => {
    if (type === 'relayList') {
      await daemonState.beforeList()
    }
    if (type === 'relayClose') {
      closeRequests.push(type)
      await daemonState.beforeClose()
    }
    if (daemonState.silent) {
      throw new Error(`${type} timed out`)
    }
    if (type === 'relayClose') {
      daemonState.listed = []
      return { closed: true }
    }
    return answer(type, ...rest)
  })
  await restartUnder(current, client)
  await current.store.backfillBackgroundSessions(() => false)
  setStructuredAgentSessionHost(current.host)
  return { current, client, daemonState, closeRequests }
}

it.each(['its owner is unproven', 'its connection was lost'])(
  'never reports a worker stopped while its daemon is silent and %s',
  async (when) => {
    const { client, daemonState } = await unlistedKeptChat(when === 'its connection was lost')
    // The remembered stop's own retry waits behind each close.
    daemonState.beforeList = async () => client.connectedListeners.each((hello) => hello())

    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(
        await closeStructuredAgentSessionChild(SESSION, { evictedBy: 'worker-stop' })
      ).toMatchObject({ stopped: false, closeAttempted: true })
    }
  }
)

it('reports a worker stopped when its agent exited but recording the exit failed', async () => {
  const current = await relayedWorkingChat('r-1')
  setStructuredAgentSessionHost(current.host)
  const generation = vi
    .spyOn(current.journal().reads, 'generation')
    .mockRejectedValueOnce(new Error('journal read failed'))

  expect(
    await closeStructuredAgentSessionChild(SESSION, { evictedBy: 'worker-stop' })
  ).toMatchObject({ stopped: true })
  expect(generation).toHaveBeenCalled()
})

it('reports a worker stopped when its held agent is gone but settling its messages failed', async () => {
  const { current, daemonState } = await unlistedKeptChat(true, 'r-gone')
  await current.host.conversation(SESSION)
  daemonState.silent = false
  daemonState.listed = []
  let turnsAtFailure: string[] = []
  vi.spyOn(current.journal(), 'markQueueReopen').mockImplementation(async () => {
    turnsAtFailure = await turnState(current)
    throw new Error('journal write failed')
  })

  expect(
    await closeStructuredAgentSessionChild(SESSION, { evictedBy: 'worker-stop' })
  ).toMatchObject({ stopped: true })
  expect(turnsAtFailure).toEqual(['interrupted'])
})

it.each(['before the queued close runs', 'during its liveness check'])(
  'keeps the agent of a chat reopened %s',
  async (when) => {
    const { current, daemonState, closeRequests } = await unlistedKeptChat()
    daemonState.silent = false
    await current.store.setSessionTabVisibility(SESSION, false)
    const reopen = async () => {
      daemonState.beforeList = async () => {}
      await current.store.setSessionTabVisibility(SESSION, true)
    }

    if (when === 'during its liveness check') {
      daemonState.beforeList = reopen
      await current.host.close(SESSION, 'user-close')
    } else {
      let close: Promise<void> | undefined
      await current.host.serialize(SESSION, async () => {
        close = current.host.close(SESSION, 'user-close')
        await reopen()
      })
      await close
    }

    expect(current.store.isSessionExplicitlyClosed(SESSION)).toBe(false)
    expect(closeRequests).toEqual([])
  }
)

it('settles the turn of a chat reopened while its close went unanswered', async () => {
  const { current, client, daemonState } = await unlistedKeptChat(false, 'r-reopened-unanswered')
  daemonState.silent = false
  await current.host.conversation(SESSION)
  await current.store.setSessionTabVisibility(SESSION, false)
  daemonState.beforeClose = async () => {
    daemonState.silent = true
    await current.store.setSessionTabVisibility(SESSION, true)
  }
  await current.host.close(SESSION, 'user-close')
  expect(current.host.hasSession(SESSION)).toBe(true)
  expect(await turnState(current)).toEqual(['running'])

  daemonState.listed = []
  daemonState.silent = false
  client.connectedListeners.each((hello) => hello())

  await eventually(async () => expect(await turnState(current)).toEqual(['interrupted']))
})

it('ends the agent of a chat closed while its daemon was silent once the daemon answers', async () => {
  const { current, client, daemonState, closeRequests } = await unlistedKeptChat()
  await current.store.setSessionTabVisibility(SESSION, false)
  await expect(current.host.close(SESSION, 'user-close')).rejects.toThrow('stop-provider-child')

  daemonState.silent = false
  client.connectedListeners.each((hello) => hello())

  await eventually(() => expect(closeRequests).toEqual(['relayClose']))
  await current.host.conversation(SESSION)
  await eventually(async () => expect(await turnState(current)).toEqual(['interrupted']))
})
