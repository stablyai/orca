// #81992: the host now sends an early availability snapshot before its `--version` checks finish.
// The + menu may show that list, but `acquireAgentLaunchChoices` must keep waiting for the
// version-checked snapshot so a too-old CLI is never offered for launch.
import { afterEach, expect, it, vi } from 'vitest'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { acquireAgentLaunchChoices } from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import {
  acquireHostStructuredAgentAvailability,
  firstHostStructuredAgentAvailability,
  readHostStructuredAgentAvailability,
  readSettledHostStructuredAgentAvailability
} from './host-structured-agent-availability'

const streams = vi.hoisted(
  (): { method: string; onEvent: (frame: unknown) => void; onClose: () => void }[] => []
)

vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: vi.fn(
    async (
      _target: unknown,
      method: string,
      _params: unknown,
      callbacks: { onEvent: (frame: unknown) => void; onClose: () => void }
    ) => {
      streams.push({ method, onEvent: callbacks.onEvent, onClose: callbacks.onClose })
      return { unsubscribe: () => {} }
    }
  )
}))

async function tick(): Promise<void> {
  // Flush promise continuations without waiting on wall-clock time.
  for (let i = 0; i < 20; i++) {
    await Promise.resolve()
  }
}

afterEach(() => {
  streams.length = 0
  setLocalRuntimeCapabilitiesForTests(null)
})

it('shows the early snapshot but keeps acquireAgentLaunchChoices waiting until versions settle', async () => {
  setLocalRuntimeCapabilitiesForTests(['agent-session.structured.availability.v1'])
  let answered = false
  const choices = acquireAgentLaunchChoices({ kind: 'floating' }, async () => [
    'claude',
    'codex'
  ]).then((result) => {
    answered = true
    return result
  })
  await vi.waitFor(() => expect(streams.length).toBeGreaterThan(0))
  const stream = streams[0]

  stream.onEvent({
    type: 'availability',
    versionsPending: true,
    agents: [
      { agent: 'claude', state: 'available', chatProgram: 'available' },
      { agent: 'codex', state: 'unknown', chatProgram: 'available' }
    ]
  })
  await tick()
  const early = readHostStructuredAgentAvailability('local', null, undefined)
  expect(early.state).toBe('received')
  expect(answered).toBe(false)

  stream.onEvent({
    type: 'availability',
    agents: [
      { agent: 'claude', state: 'available', chatProgram: 'available' },
      { agent: 'codex', state: 'refused', reason: 'too-old', chatProgram: 'available' }
    ]
  })
  await choices
  const settled = readHostStructuredAgentAvailability('local', null, undefined)
  expect(settled.state === 'received' && settled.byAgent.get('codex')).toMatchObject({
    state: 'refused',
    reason: 'too-old'
  })
})

it('renews the settlement barrier when a settled stream enters a pending recheck', async () => {
  const owner = {
    target: { kind: 'local' as const },
    executionHostId: 'recheck-host',
    runtimeId: null,
    pairingRevision: undefined
  }
  const release = acquireHostStructuredAgentAvailability(owner)
  await vi.waitFor(() => expect(streams.length).toBeGreaterThan(0))
  const stream = streams[0]

  // Initial settled frame resolves the first barrier.
  stream.onEvent({
    type: 'availability',
    agents: [{ agent: 'claude', state: 'available', chatProgram: 'available' }]
  })
  await firstHostStructuredAgentAvailability(owner)

  // A subsequent pending recheck must renew the barrier until it settles.
  stream.onEvent({
    type: 'availability',
    versionsPending: true,
    agents: [
      { agent: 'claude', state: 'available', chatProgram: 'available' },
      { agent: 'codex', state: 'unknown', chatProgram: 'available' }
    ]
  })
  let settledAfterRecheck = false
  const waiter = firstHostStructuredAgentAvailability(owner).then(() => {
    settledAfterRecheck = true
  })
  await tick()
  expect(settledAfterRecheck).toBe(false)

  stream.onEvent({
    type: 'availability',
    agents: [
      { agent: 'claude', state: 'available', chatProgram: 'available' },
      { agent: 'codex', state: 'refused', reason: 'too-old', chatProgram: 'available' }
    ]
  })
  await waiter
  expect(settledAfterRecheck).toBe(true)
  release()
})

it('keeps provisional display data on stream loss without exposing it as settled to launch acquisition', async () => {
  const owner = {
    target: { kind: 'local' as const },
    executionHostId: 'loss-host',
    runtimeId: null,
    pairingRevision: undefined
  }
  const release = acquireHostStructuredAgentAvailability(owner)
  await vi.waitFor(() => expect(streams.length).toBeGreaterThan(0))
  const stream = streams[0]

  stream.onEvent({
    type: 'availability',
    versionsPending: true,
    agents: [{ agent: 'codex', state: 'unknown', chatProgram: 'available' }]
  })
  expect(readHostStructuredAgentAvailability('loss-host', null, undefined).state).toBe('received')
  expect(readSettledHostStructuredAgentAvailability('loss-host', null, undefined).state).toBe(
    'pending'
  )

  const waiter = firstHostStructuredAgentAvailability(owner)
  stream.onClose()
  // Waiters must be released rather than hanging indefinitely.
  await waiter

  // Display keeps the provisional snapshot, while settled launch state reports unavailable.
  expect(readHostStructuredAgentAvailability('loss-host', null, undefined).state).toBe('received')
  expect(readSettledHostStructuredAgentAvailability('loss-host', null, undefined).state).toBe(
    'unavailable'
  )
  release()
})

it('settles on the unmarked frame of an older host, whose strict params accept no new key', async () => {
  vi.mocked(subscribeRuntimeRpc).mockImplementationOnce(async (_target, _method, params, host) => {
    if (JSON.stringify(params) === '{}') {
      host.onEvent({
        type: 'availability',
        agents: [{ agent: 'codex', state: 'available', chatProgram: 'available' }]
      })
    } else {
      host.onError({ code: 'invalid_argument' })
    }
    return { unsubscribe: () => {} }
  })
  const owner = {
    target: { kind: 'environment' as const, environmentId: 'older' },
    executionHostId: 'runtime:older',
    runtimeId: 'older-runtime',
    pairingRevision: 1
  }
  const release = acquireHostStructuredAgentAvailability(owner)
  await firstHostStructuredAgentAvailability(owner)

  const settled = readSettledHostStructuredAgentAvailability('runtime:older', 'older-runtime', 1)
  expect(settled.state === 'received' && settled.byAgent.get('codex')).toEqual({
    agent: 'codex',
    state: 'available',
    chatProgram: 'available'
  })
  release()
})
