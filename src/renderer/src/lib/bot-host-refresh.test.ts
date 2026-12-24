// A host that stays connected but stops answering reads again on its own, so the sidebar list
// recovers instead of waiting for the next notice or reconnect.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type PendingRead = {
  resolve: (answer: { bots: [] }) => void
  reject: (error: Error) => void
}
type MockHosts = {
  live: Map<string, boolean>
  failed: Set<string>
  pending: PendingRead[]
}

const hosts = vi.hoisted((): MockHosts => ({
  live: new Map(),
  failed: new Set(),
  pending: []
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: () => new Promise((resolve, reject) => hosts.pending.push({ resolve, reject }))
}))

vi.mock('./bot-catalog-snapshot', () => ({
  readBotHostState: (hostId: string) => (hosts.live.get(hostId) ? 'live' : null),
  readLiveBotHostIds: () => [...hosts.live.entries()].filter(([, live]) => live).map(([id]) => id),
  markBotsListFailed: (hostId: string) => hosts.failed.add(hostId),
  readBotNeedsYouStaleAt: () => undefined,
  publishBots: vi.fn(),
  publishBotNeedsYou: vi.fn()
}))

vi.mock('./bot-hosts', () => ({
  botHostTarget: () => ({ kind: 'local' })
}))

import { refreshBotHost } from './bot-host-refresh'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  hosts.pending.length = 0
})

async function startRead(hostId: ExecutionHostId): Promise<void> {
  void refreshBotHost(hostId)
  await vi.advanceTimersByTimeAsync(0)
}

async function failRead(): Promise<void> {
  const read = hosts.pending.shift()
  if (!read) {
    throw new Error('no read out')
  }
  read.reject(new Error('bots_list_failed'))
  await vi.advanceTimersByTimeAsync(0)
}

async function answerRead(): Promise<void> {
  const read = hosts.pending.shift()
  if (!read) {
    throw new Error('no read out')
  }
  read.resolve({ bots: [] })
  await vi.advanceTimersByTimeAsync(0)
}

it('reads again on its own after a failed read while the host stays connected', async () => {
  hosts.live.set('ssh:t-retry', true)
  await startRead('ssh:t-retry')
  expect(hosts.pending).toHaveLength(1)
  await failRead()
  // The failure schedules its own re-read; nothing else asks for this host.
  await vi.advanceTimersByTimeAsync(2_000)
  expect(hosts.pending).toHaveLength(1)
  await failRead()
  await vi.advanceTimersByTimeAsync(4_000)
  expect(hosts.pending).toHaveLength(1)
})

it('grows the wait across consecutive failures instead of asking every couple of seconds', async () => {
  hosts.live.set('ssh:t-backoff', true)
  await startRead('ssh:t-backoff')
  await failRead()
  await vi.advanceTimersByTimeAsync(1_900)
  expect(hosts.pending).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(100)
  await failRead()
  await vi.advanceTimersByTimeAsync(3_900)
  expect(hosts.pending).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(100)
  expect(hosts.pending).toHaveLength(1)
})

it('stops asking once the host disconnects', async () => {
  hosts.live.set('ssh:t-gone', true)
  await startRead('ssh:t-gone')
  await failRead()
  hosts.live.set('ssh:t-gone', false)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(hosts.pending).toHaveLength(0)
})

it('a read asked from outside the chain starts the backoff over after it fails', async () => {
  hosts.live.set('ssh:t-reset', true)
  await startRead('ssh:t-reset')
  await failRead()
  await vi.advanceTimersByTimeAsync(2_000)
  await failRead()
  // A notice-driven read supersedes the chain.
  await startRead('ssh:t-reset')
  await answerRead()
  // The next failure starts over from the first delay.
  await startRead('ssh:t-reset')
  await failRead()
  await vi.advanceTimersByTimeAsync(1_900)
  expect(hosts.pending).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(100)
  expect(hosts.pending).toHaveLength(1)
})
