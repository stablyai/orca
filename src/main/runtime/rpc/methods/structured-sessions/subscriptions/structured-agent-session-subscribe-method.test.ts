import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { STRUCTURED_AGENT_SESSION_METHODS } from '../structured-agent-session'
import { dispatcher, hostStub } from '../protocol/structured-agent-session-rpc.test-fixture'
import { request } from '../protocol/structured-agent-session-rpc-client.test-fixture'

const CAPS = [
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
]

afterEach(() => {
  setStructuredAgentSessionHost(null)
})

describe('agentSession.subscribe pending host installation cancellation', () => {
  it('cancels a pending subscribe when agentSession.unsubscribe arrives before host installation finishes', async () => {
    const cleanups = new Map<string, () => void>()
    let finishInstall!: () => void
    const installGate = new Promise<void>((resolve) => {
      finishInstall = resolve
    })
    const host = hostStub()
    const subscribeSpy = vi.spyOn(host, 'subscribe')

    const runtime = {
      ensureStructuredAgentSessionHost: vi.fn(async () => {
        await installGate
        setStructuredAgentSessionHost(host)
      }),
      registerSubscriptionCleanup: vi.fn((id: string, cleanup: () => void) => {
        cleanups.set(id, cleanup)
      }),
      cleanupSubscription: vi.fn((id: string) => {
        const cleanup = cleanups.get(id)
        if (cleanup) {
          cleanups.delete(id)
          cleanup()
        }
      }),
      cleanupSubscriptionsByPrefix: vi.fn((prefix: string) => {
        for (const [id, cleanup] of cleanups.entries()) {
          if (id.startsWith(prefix)) {
            cleanups.delete(id)
            cleanup()
          }
        }
      })
    }

    const rpc = dispatcher(runtime, STRUCTURED_AGENT_SESSION_METHODS)
    const client = {
      connectionId: 'conn-1',
      clientKind: 'runtime' as const,
      clientCapabilities: CAPS
    }
    const subscribePromise = rpc.dispatchStreaming(
      { ...request('agentSession.subscribe', { sessionId: 'sess-pending' }), id: 'req-sub-1' },
      () => {},
      client
    )

    // Ensure the subscribe handler has bound cleanup and is awaiting lazy host installation.
    await Promise.resolve()
    expect(cleanups.size).toBe(1)

    // Unsubscribe arrives on the same shared control socket before installation finishes.
    await rpc.dispatchStreaming(
      {
        ...request('agentSession.unsubscribe', {
          sessionId: 'sess-pending',
          subscriptionId: 'req-sub-1'
        }),
        id: 'req-unsub-1'
      },
      () => {},
      client
    )
    expect(cleanups.size).toBe(0)

    finishInstall()
    await subscribePromise
    expect(subscribeSpy).not.toHaveBeenCalled()
  })

  it('releases the bound cleanup registration if host installation fails', async () => {
    const cleanups = new Map<string, () => void>()
    const runtime = {
      ensureStructuredAgentSessionHost: vi.fn(async () => {
        throw new Error('install failed')
      }),
      registerSubscriptionCleanup: vi.fn((id: string, cleanup: () => void) => {
        cleanups.set(id, cleanup)
      }),
      cleanupSubscription: vi.fn((id: string) => {
        const cleanup = cleanups.get(id)
        if (cleanup) {
          cleanups.delete(id)
          cleanup()
        }
      }),
      cleanupSubscriptionsByPrefix: vi.fn()
    }

    const rpc = dispatcher(runtime, STRUCTURED_AGENT_SESSION_METHODS)
    const replies: string[] = []
    await rpc.dispatchStreaming(
      { ...request('agentSession.subscribe', { sessionId: 'sess-fail' }), id: 'req-sub-fail' },
      (raw) => replies.push(raw),
      {
        connectionId: 'conn-1',
        clientKind: 'runtime',
        clientCapabilities: CAPS
      }
    )

    expect(replies[0]).toContain('"ok":false')
    expect(cleanups.size).toBe(0)
  })
})
