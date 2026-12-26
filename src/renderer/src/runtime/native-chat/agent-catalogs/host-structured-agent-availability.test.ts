// #81992: the host now sends an early availability snapshot before its `--version` checks finish.
// The + menu may show that list, but `acquireAgentLaunchChoices` must keep waiting for the
// version-checked snapshot so a too-old CLI is never offered for launch.
import { afterEach, expect, it, vi } from 'vitest'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { acquireAgentLaunchChoices } from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import { readHostStructuredAgentAvailability } from './host-structured-agent-availability'

const streams = vi.hoisted((): { method: string; onEvent: (frame: unknown) => void }[] => [])

vi.mock('../../rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: vi.fn(
    async (
      _target: unknown,
      method: string,
      _params: unknown,
      callbacks: { onEvent: (frame: unknown) => void }
    ) => {
      streams.push({ method, onEvent: callbacks.onEvent })
      return { unsubscribe: () => {} }
    }
  )
}))

const tick = () => new Promise((resolve) => setTimeout(resolve, 20))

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
