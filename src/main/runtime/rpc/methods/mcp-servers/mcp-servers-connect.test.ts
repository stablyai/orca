import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { McpServerAdd } from '#shared/rpc-contract/mcp-servers-params'
import { installFakeAppEnvironment } from '../../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { readMcpHostList } from '../../../../mcp-servers/mcp-host-list'
import { initOrcaProfilePaths } from '../../../../orca-profiles/profile-storage-paths'
import type { RpcContext } from '../../core'
import { readClientWriteAnswer } from '../client-writes/client-write-answers'
import { MCP_SERVER_METHODS } from './mcp-servers'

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
      await expect(connect!.handler(params, context)).rejects.toMatchObject({
        code: 'mcp_server_not_for_caller'
      })
    }
  })
})

describe('mcpServers.add', () => {
  it('finishes for a phone whose line dropped and tells it the one server it added', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'mcp-add-lost-reply-'))
    try {
      installFakeAppEnvironment({ getPath: () => userData })
      initOrcaProfilePaths()
      const add = MCP_SERVER_METHODS.find((method) => method.name === 'mcpServers.add')
      const line = new AbortController()
      const phone = pairedContext({
        pairedDeviceId: 'phone',
        caller: { kind: 'paired-device', deviceId: 'phone' },
        signal: line.signal
      })
      Object.assign(phone, {
        runtime: { parts: { events: { notifyMcpServersChanged: () => {} } } }
      })
      const params = McpServerAdd.parse({ source: 'npx my-server', clientWriteId: 'write-1' })
      const adding = add!.handler(params, phone)
      line.abort()
      await expect(adding).resolves.toMatchObject({ server: { name: 'my' } })
      await expect(
        readClientWriteAnswer('mcpServers.add', 'write-1', phone)
      ).resolves.toMatchObject({ server: { name: 'my' } })
      expect((await readMcpHostList()).servers.map((server) => server.name)).toEqual(['my'])
    } finally {
      await rm(userData, { recursive: true, force: true })
    }
  })
})
