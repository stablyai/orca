import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusEventRecord } from '../../../shared/rpc-contract/events/agent-status-events'
import { AgentStatusSubscriptions } from './agent-status-subscriptions'

const working: AgentStatusEventRecord = {
  type: 'agent.status.changed',
  payload: {
    workspaceId: 'repo::/workspace',
    terminalId: 'term_1',
    state: 'working',
    receivedAt: 10
  }
}

describe('agent status subscriptions', () => {
  it('keeps exact terminal/host filters and preserves order across subscribe-then-snapshot', async () => {
    const subscriptions = new AgentStatusSubscriptions()
    const caller = 'paired-cli:device-a'
    const id = subscriptions.start(caller, {
      terminal: 'term_1',
      workspace: { key: 'repo::/workspace', connectionId: 'ssh-a' }
    })
    try {
      subscriptions.publish(working, 'repo::/workspace', 'ssh-b')
      subscriptions.publish(working, 'other::/workspace', 'ssh-a')
      subscriptions.publish(
        { ...working, payload: { ...working.payload, terminalId: 'term_2' } },
        'repo::/workspace',
        'ssh-a'
      )
      const waiting: AgentStatusEventRecord = {
        ...working,
        payload: { ...working.payload, state: 'waiting', receivedAt: 11 }
      }
      subscriptions.publish(working, 'repo::/workspace', 'ssh-a')
      subscriptions.publish(waiting, 'repo::/workspace', 'ssh-a')
      expect(await subscriptions.read('paired-cli:device-b', id)).toEqual({ kind: 'lost' })
      subscriptions.stop('local-cli', id)
      expect(await subscriptions.read(caller, id)).toEqual({
        kind: 'events',
        events: [working, waiting]
      })
    } finally {
      subscriptions.clear()
    }
  })

  it('reports loss instead of returning a truncated buffer and wakes a pending read on abort', async () => {
    const subscriptions = new AgentStatusSubscriptions()
    const overflowing = subscriptions.start('local-cli', {})
    const abortable = subscriptions.start('paired-cli:device-a', { terminal: 'term_2' })
    const request = new AbortController()
    const pending = subscriptions.read('paired-cli:device-a', abortable, request.signal)
    for (let n = 0; n < 65; n++) {
      subscriptions.publish(working, 'repo::/workspace', null)
    }
    expect(await subscriptions.read('local-cli', overflowing)).toEqual({ kind: 'lost' })
    request.abort()
    expect(await pending).toEqual({ kind: 'lost' })
    expect(subscriptions.hasListeners).toBe(false)
  })

  it('expires idle leases and wakes an inactive terminal with an empty heartbeat', async () => {
    vi.useFakeTimers()
    const subscriptions = new AgentStatusSubscriptions()
    try {
      const id = subscriptions.start('local-cli', { terminal: 'term_1' })
      const pending = subscriptions.read('local-cli', id)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await pending).toEqual({ kind: 'events', events: [] })
      const next = subscriptions.read('local-cli', id)
      subscriptions.publish(working, 'repo::/workspace', null)
      expect(await next).toEqual({ kind: 'events', events: [working] })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await subscriptions.read('local-cli', id)).toEqual({ kind: 'lost' })
      expect(subscriptions.hasListeners).toBe(false)
    } finally {
      subscriptions.clear()
      vi.useRealTimers()
    }
  })
})
