import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getRuntimeMetadataPath } from '#shared/remote-runtime/bootstrap/runtime-bootstrap'
import { hostLineagePolicy } from '../../hosts/host-lineage-policy'
import { expect, it, vi } from 'vitest'
import { RUNTIME_PROTOCOL_VERSION } from '#shared/remote-runtime/protocol/protocol-version'
import { RuntimeClient } from '../client'

it('does not advertise enforcement from an unverified paired status field', async () => {
  const client = new RuntimeClient(process.cwd(), undefined, null, 'test-host')
  const status = {
    runtimeId: 'test',
    runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION,
    graphStatus: 'ready',
    workspaceLineagePolicy: 'same-project',
    capabilities: new Array<string>()
  }
  vi.spyOn(client, 'call').mockResolvedValue({
    id: 'status',
    ok: true,
    result: status,
    _meta: { runtimeId: 'test' }
  })
  expect((await client.getCliStatus()).result.runtime).not.toHaveProperty('workspaceLineagePolicy')
  status.capabilities.push('workspace.lineage-policy.v1')
  expect((await client.getCliStatus()).result.runtime.workspaceLineagePolicy).toBe('same-project')
  status.workspaceLineagePolicy = 'any-project'
  expect((await client.getCliStatus()).result.runtime.workspaceLineagePolicy).toBe('any-project')
  status.workspaceLineagePolicy = 'unknown'
  expect((await client.getCliStatus()).result.runtime).not.toHaveProperty('workspaceLineagePolicy')
})

// A legacy local host can send a field it cannot enforce. Only an advertised
// capability plus a valid readback is evidence that a policy was installed.
it.skipIf(process.platform === 'win32')(
  'confirms policy writes over the legacy Unix transport',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-policy-'))
    const endpoint = join(dir, 'rpc.sock')
    const runtimeId = 'test-runtime'
    const capabilities: string[] = []
    let policy: string | undefined
    let save = false
    let writes = 0
    const server = createServer((socket) => {
      let buffer = ''
      socket.on('data', (chunk) => {
        buffer += chunk.toString()
        if (!buffer.includes('\n')) {
          return
        }
        const request: { id: string; method: string; params?: { workspaceLineagePolicy: string } } =
          JSON.parse(buffer.trim())
        if (request.method === 'settings.update') {
          writes++
          if (save && request.params) {
            policy = request.params.workspaceLineagePolicy
          }
        }
        const result = {
          runtimeId,
          graphStatus: 'ready',
          capabilities,
          workspaceLineagePolicy: policy,
          runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
          minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
        }
        socket.end(
          `${JSON.stringify({ id: request.id, ok: true, result, _meta: { runtimeId } })}\n`
        )
      })
    })
    try {
      server.listen(endpoint)
      await once(server, 'listening')
      writeFileSync(
        getRuntimeMetadataPath(dir),
        JSON.stringify({
          runtimeId,
          pid: process.pid,
          authToken: randomUUID(),
          startedAt: 1_700_000_000_000,
          transport: { kind: 'unix', endpoint }
        })
      )
      const client = new RuntimeClient(dir, undefined, null, null)
      const change = () =>
        hostLineagePolicy({
          client,
          cwd: dir,
          json: false,
          flags: new Map([['policy', 'same-project']])
        })
      const status = async () => (await client.getCliStatus()).result.runtime
      expect(await status()).not.toHaveProperty('workspaceLineagePolicy')
      policy = 'same-project'
      expect(await status()).not.toHaveProperty('workspaceLineagePolicy')
      await expect(change()).rejects.toMatchObject({ code: 'incompatible_runtime' })
      expect(writes).toBe(0)

      capabilities.push('workspace.lineage-policy.v1')
      policy = 'any-project'
      expect((await status()).workspaceLineagePolicy).toBe('any-project')
      await expect(change()).rejects.toMatchObject({ code: 'runtime_error' })
      save = true
      await change()
      expect((await status()).workspaceLineagePolicy).toBe('same-project')
      expect(writes).toBe(2)
    } finally {
      server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
