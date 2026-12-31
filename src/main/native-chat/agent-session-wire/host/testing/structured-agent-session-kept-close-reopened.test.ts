import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { ProviderRelayInfo } from '../../../../daemon/protocol/daemon-provider-relay-protocol'
import {
  installProviderRelayRoute,
  registerReattachableProviderRelayAgent,
  setProviderRelayRunPlacement
} from '../../../../provider-relay/app-provider-relays'
import * as attribution from '../../../../runtime/agent-session/records/agent-session-runtime-attribution'
import { readTestJournalSnapshot } from '../../../agent-session-journal/chat-reads/journal-observation.test-support'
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
  installProviderRelayRoute(null)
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
