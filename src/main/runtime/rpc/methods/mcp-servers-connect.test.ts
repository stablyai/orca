import { describe, expect, it } from 'vitest'
import type { RpcContext } from '../core'
import { MCP_SERVER_METHODS } from './mcp-servers'

const attest = MCP_SERVER_METHODS.find((method) => method.name === 'mcpServers.attest')
const connect = MCP_SERVER_METHODS.find((method) => method.name === 'mcpServers.connect')

// Any read of the runtime means the call got past the boundary toward a secret.
const untouchable = new Proxy(
  {},
  {
    get: (_target, key) => {
      throw new Error(`the runtime was read (${String(key)})`)
    }
  }
)

function pairedContext(extra: Partial<RpcContext>): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method must refuse before reading anything else.
  return { runtime: untouchable, ...extra } as unknown as RpcContext
}

describe('mcpServers.connect', () => {
  it('refuses every paired device before reading a relay token or secret env', async () => {
    const params = { id: 'linear', agent: 'cursor', workspaceId: null }
    // A paired phone or desktop, and the orca CLI using that device's pairing, as the transport stamps them.
    for (const context of [
      pairedContext({ pairedDeviceId: 'd', caller: { kind: 'paired-device', deviceId: 'd' } }),
      pairedContext({
        pairedDeviceId: 'd',
        caller: { kind: 'paired-device', deviceId: 'd', agent: true }
      })
    ]) {
      await expect(attest!.handler({}, context)).rejects.toMatchObject({
        code: 'mcp_server_not_for_caller'
      })
      await expect(connect!.handler(params, context)).rejects.toMatchObject({
        code: 'mcp_server_not_for_caller'
      })
    }
  })
})
