// QA: a Mac's status feed for a relayed WSL host retried every 5 s, forever, once its machine had
// stopped the host idle, and the first retry relaunched it. The feed waits for the host to be listed
// awake (a person's wake re-reads the list) and then follows it again.
import { afterEach, expect, it, vi } from 'vitest'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'

const mocks = vi.hoisted(() => ({
  opened: new Array<{ onError: (error: unknown) => void }>()
}))
vi.mock('../../rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => true
}))
vi.mock('../requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSessionStatus: async (
    _target: unknown,
    _onEvent: unknown,
    onError: (error: unknown) => void
  ) => {
    mocks.opened.push({ onError })
    return { unsubscribe: () => {} }
  }
}))

const { getStructuredAgentSessionStatusFeed, resetStructuredAgentSessionStatusFeedsForTests } =
  await import('./structured-agent-session-status-feed')

const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'win',
  hostEnvironmentId: 'wsl:bots1'
})
const listed = (idle: boolean): RelayedWslHostView => ({
  environmentId: RELAYED,
  pairedEnvironmentId: 'win',
  pairedName: 'q10',
  label: 'bots1',
  distro: 'bots1',
  relay: 'ready',
  ...(idle ? { idle: true as const } : {})
})
const flush = () => vi.advanceTimersByTimeAsync(0)

afterEach(() => {
  resetStructuredAgentSessionStatusFeedsForTests()
  setRelayedWslHosts([])
  mocks.opened.length = 0
  vi.useRealTimers()
})

it('stops retrying a host listed asleep and follows it again once it is listed awake', async () => {
  vi.useFakeTimers()
  setRelayedWslHosts([listed(false)])
  getStructuredAgentSessionStatusFeed({ kind: 'environment', environmentId: RELAYED }).activate()
  await flush()
  expect(mocks.opened).toHaveLength(1)

  // The host stops idle: its stream errors, and its machine now lists it asleep.
  setRelayedWslHosts([listed(true)])
  mocks.opened[0].onError(new Error('orcad stopped idle'))
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(mocks.opened).toHaveLength(1)

  // A person wakes it; the list read after says it is awake: one reopen, no storm.
  setRelayedWslHosts([listed(false)])
  await flush()
  expect(mocks.opened).toHaveLength(2)
})

it('never opens a feed for a host already listed asleep', async () => {
  vi.useFakeTimers()
  setRelayedWslHosts([listed(true)])
  getStructuredAgentSessionStatusFeed({ kind: 'environment', environmentId: RELAYED }).activate()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(mocks.opened).toHaveLength(0)
})
