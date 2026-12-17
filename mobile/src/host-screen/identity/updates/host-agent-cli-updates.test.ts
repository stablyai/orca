import { expect, it } from 'vitest'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  checkHostAgentCliUpdates,
  runHostAgentCliUpdate,
  forgetHostAgentCliUpdates,
  getHostAgentCliUpdates
} from './host-agent-cli-updates'

function fixtureClient(sendRequest: RpcClient['sendRequest']): RpcClient {
  const unused = (): never => {
    throw new Error('Unexpected transport operation')
  }
  return {
    subscribe: unused,
    updateTerminalSubscriptionViewport: unused,
    getState: unused,
    getReconnectAttempt: unused,
    getLastConnectedAt: unused,
    onStateChange: unused,
    notifyForeground: unused,
    close: unused,
    sendRequest
  }
}
it.each(['event', 'answer'])(
  'refreshes once per finished run when the %s arrives first',
  async (first) => {
    const hostId = `fixture-${first}`
    let checks = 0
    const finish = (runId: string) =>
      checkHostAgentCliUpdates(hostId, client, { force: true, runId })
    const client = fixtureClient(async (method) => {
      if (method === 'agentCliUpdate.check') {
        checks++
        return { id: method, ok: true, result: { updates: [] } }
      }
      if (first === 'event') {
        await finish('one')
      }
      return {
        id: method,
        ok: true,
        result: { ok: false, output: 'fixture failure', runId: 'one' }
      }
    })
    try {
      await checkHostAgentCliUpdates(hostId, client)
      expect(await runHostAgentCliUpdate(hostId, client, 'claude')).toBe(true)
      await checkHostAgentCliUpdates(hostId, client)
      if (first === 'answer') {
        await finish('one')
      }
      expect(checks).toBe(2)
      await finish('other-client')
      expect(checks).toBe(3)
    } finally {
      forgetHostAgentCliUpdates(hostId)
    }
  }
)

it.each(['completed', 'in flight', 'queued after failure', 'shared then failed'])(
  'keeps the post-finish offer when the check is %s',
  async (order) => {
    const hostId = order

    let checks = 0
    const gate = Promise.withResolvers<void>()
    let refresh: Promise<void> | undefined
    const finish = (runId: string) =>
      checkHostAgentCliUpdates(hostId, client, { force: true, runId })
    const client = fixtureClient(async (method) => {
      if (method === 'agentCliUpdate.check') {
        checks++
        if (checks === 2 && order === 'queued after failure') {
          throw new Error('older check failed')
        }
        if (checks === 2 && order === 'shared then failed') {
          await gate.promise
          throw new Error('shared check failed')
        }
        if (checks === 2 && order === 'in flight') {
          await gate.promise
        }
        return {
          id: method,
          ok: true,
          result: {
            updates: [
              {
                agent: 'claude',
                installedVersion: '1',
                latestVersion: checks === 1 ? '2' : '3',
                runnable: true,
                command: 'fixture'
              }
            ]
          }
        }
      }
      if (order === 'queued after failure') {
        void finish('previous')
      }
      refresh = finish('one')
      if (order !== 'in flight' && order !== 'shared then failed') {
        await refresh
      }
      return { id: method, ok: true, result: { ok: true, runId: 'one' } }
    })
    try {
      await checkHostAgentCliUpdates(hostId, client)
      await runHostAgentCliUpdate(hostId, client, 'claude')
      gate.resolve()
      await refresh
      if (order === 'shared then failed') {
        await Promise.resolve()
        expect(checks).toBe(3)
      }
      await checkHostAgentCliUpdates(hostId, client)
      expect(checks).toBe(
        order === 'queued after failure' || order === 'shared then failed' ? 3 : 2
      )
      expect(getHostAgentCliUpdates(hostId).updates[0]?.latestVersion).toBe('3')
    } finally {
      forgetHostAgentCliUpdates(hostId)
    }
  }
)
