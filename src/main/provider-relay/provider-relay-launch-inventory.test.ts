import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  beginProviderRelayRunAsk,
  forgetProviderRelayRunVerdict,
  noteProviderRelayRunVerdict,
  providerRelayRunUnknown
} from './provider-relay-launch-inventory'
import { dropListedProviderRelay } from './provider-relay-chat-drop'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionRunPlacement,
  withRelayedRunIdleStopped
} from '#shared/agent-session/lifecycle/agent-session-run-placement'
import type { ProviderRelayChannel } from './provider-relay-channel'
import { keepListedProviderRelays } from './provider-relay-listing-cleanup'
import { installProviderRelayRecords } from './provider-relay-placed-records'
import { registerReattachableProviderRelayAgent } from './provider-relay-agent-capabilities'

describe("a chat's unknown run verdict", () => {
  it('comes only from the newest ask that started after the last close, deletion or new run', () => {
    // A starts, the chat closes, B starts and answers gone, then A answers unknown.
    const a = beginProviderRelayRunAsk('c')
    forgetProviderRelayRunVerdict('c')
    const b = beginProviderRelayRunAsk('c')
    noteProviderRelayRunVerdict('c', b, 'gone')
    noteProviderRelayRunVerdict('c', a, 'unknown')
    expect(providerRelayRunUnknown('c')).toBe(false)

    const c = beginProviderRelayRunAsk('c')
    noteProviderRelayRunVerdict('c', c, 'unknown')
    expect(providerRelayRunUnknown('c')).toBe(true)
    const thrown = beginProviderRelayRunAsk('c')
    noteProviderRelayRunVerdict('c', thrown, null)
    expect(providerRelayRunUnknown('c')).toBe(true)

    // A conclusive answer is never undone by an unknown from an ask already in flight.
    const answer = beginProviderRelayRunAsk('c')
    const slow = beginProviderRelayRunAsk('c')
    noteProviderRelayRunVerdict('c', answer, 'kept')
    noteProviderRelayRunVerdict('c', slow, 'unknown')
    expect(providerRelayRunUnknown('c')).toBe(false)
    const after = beginProviderRelayRunAsk('c')
    noteProviderRelayRunVerdict('c', after, 'unknown')
    expect(providerRelayRunUnknown('c')).toBe(true)

    const late = beginProviderRelayRunAsk('c')
    dropListedProviderRelay('c')
    noteProviderRelayRunVerdict('c', late, 'unknown')
    expect(providerRelayRunUnknown('c')).toBe(false)
  })
})

// Released first, a chat that finished would be restarted once its daemon is gone.
it('keeps an idle-stopped shared server listed until every chat on it has saved that', async () => {
  registerReattachableProviderRelayAgent('shared-test', { shared: { dropped: () => {} } })
  onTestFinished(() => installProviderRelayRecords(null))
  const placed = (sessionId: string) => ({
    sessionId,
    lastRunPlacement: {
      fence: 1,
      kind: 'relayed',
      relayId: 'r-1',
      workload: sessionId,
      daemon: { instance: 'old', pid: 10, startedAtMs: 1 },
      agent: { hostId: 'local', pid: 11, processStartTimeMs: 1, spawnToken: 't' }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the id and placement are read.
  const record = (id: string) => placed(id) as unknown as AgentSessionRecord
  const records = new Map(['one', 'two'].map((id) => [id, record(id)]))
  const held = new Set(['r-1'])
  let diskFull = true
  installProviderRelayRecords({
    get: (id) => records.get(id) ?? null,
    list: () => [...records.values()],
    noteRunIdleStopped: async (id, instance, relayId) => {
      if (id === 'two' && diskFull) {
        throw new Error('disk full')
      }
      records.set(id, withRelayedRunIdleStopped(records.get(id)!, instance, relayId))
    },
    holdsUnreadablePlacement: () => false
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cleanup uses only these channel members.
  const channel = {
    client: {},
    daemonInstance: 'old',
    close: async (relayId: string) => held.delete(relayId)
  } as unknown as ProviderRelayChannel
  const info: ProviderRelayInfo = {
    relayId: 'r-1',
    chatKey: 'server',
    agent: 'shared-test',
    pid: 11,
    spawnedAtMs: 1,
    attached: false,
    exit: { code: 0, signal: null, idleStopped: true },
    nextSeq: 2,
    ackedSeq: 0,
    pendingCount: 0,
    outputEnded: true
  }
  await keepListedProviderRelays(channel, 'old', [info])
  await new Promise((resolve) => setImmediate(resolve))
  expect([...held]).toEqual(['r-1'])

  diskFull = false
  await keepListedProviderRelays(channel, 'old', [info])
  await vi.waitFor(() => expect(held.size).toBe(0))
  expect([...records.values()].map((record) => agentSessionRunPlacement(record))).toMatchObject([
    { idleStopped: true },
    { idleStopped: true }
  ])
})
