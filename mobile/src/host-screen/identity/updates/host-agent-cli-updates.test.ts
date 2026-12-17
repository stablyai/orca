import { expect, it } from 'vitest'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  checkHostAgentCliUpdates,
  runHostAgentCliUpdate,
  forgetHostAgentCliUpdates
} from './host-agent-cli-updates'

it.each(['event', 'answer'])(
  'refreshes once per finished run when the %s arrives first',
  async (first) => {
    const hostId = 'fixture-' + first
    let checks = 0
    const finish = (runId: string) =>
      checkHostAgentCliUpdates(hostId, client, { force: true, runId })
    const unused = (): never => {
      throw new Error('Unexpected transport operation')
    }
    const client: RpcClient = {
      subscribe: unused,
      updateTerminalSubscriptionViewport: unused,
      getState: unused,
      getReconnectAttempt: unused,
      getLastConnectedAt: unused,
      onStateChange: unused,
      notifyForeground: unused,
      close: unused,
      async sendRequest(method: string) {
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
      }
    }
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
