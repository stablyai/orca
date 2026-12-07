import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getRuntimeMetadataPath } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { RuntimeClient } from '../client'
import { getCliStatus } from './status'

const tempDirs: string[] = []

function makeRuntimeStatus(overrides: Partial<RuntimeStatus> = {}): RuntimeStatus {
  return {
    runtimeId: 'rt_cli_test',
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: 1,
    liveTabCount: 1,
    liveLeafCount: 1,
    runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    appVersion: '1.4.287',
    remoteUpdateSupport: { installMode: 'interactive', automatic: true, reason: 'available' },
    ...overrides
  }
}

async function withLocalStatusServer(
  status: RuntimeStatus,
  run: (userDataPath: string) => Promise<void>
): Promise<void> {
  const profile = await mkdtemp(join(tmpdir(), 'orca-cli-status-'))
  tempDirs.push(profile)
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-cli-status-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const request = JSON.parse(input) as { id: string }
      const reply = JSON.stringify({
        id: request.id,
        ok: true,
        result: status,
        _meta: { runtimeId: status.runtimeId }
      })
      socket.end(`${reply}\n`)
    })
  })
  try {
    server.listen(endpoint)
    await once(server, 'listening')
    await writeFile(
      getRuntimeMetadataPath(profile),
      JSON.stringify({
        runtimeId: status.runtimeId,
        pid: process.pid,
        authToken: 'fixture',
        startedAt: Date.now(),
        transports: [{ kind: windows ? 'named-pipe' : 'unix', endpoint }]
      }),
      'utf8'
    )
    await run(profile)
  } finally {
    server.close()
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('CLI status updateStatus projection', () => {
  it('copies updateStatus into local getCliStatus when present and omits it when absent', async () => {
    const downloaded = makeRuntimeStatus({
      updateStatus: { state: 'downloaded', version: '1.4.290' }
    })
    await withLocalStatusServer(downloaded, async (profile) => {
      const response = await getCliStatus(profile)
      expect(response.result.runtime.updateStatus).toEqual({
        state: 'downloaded',
        version: '1.4.290'
      })
    })

    const headless = makeRuntimeStatus()
    await withLocalStatusServer(headless, async (profile) => {
      const response = await getCliStatus(profile)
      expect(response.result.runtime).not.toHaveProperty('updateStatus')
    })
  })

  it('copies updateStatus into remote --environment RuntimeClient.getCliStatus when present and omits it when absent', async () => {
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, 'remote-box')

    const callSpy = vi.spyOn(client, 'call').mockResolvedValueOnce({
      id: 'req-1',
      ok: true,
      result: makeRuntimeStatus({
        updateStatus: { state: 'downloaded', version: '1.4.290' }
      }),
      _meta: { runtimeId: 'rt_cli_test' }
    })

    const withUpdate = await client.getCliStatus()
    expect(withUpdate.result.target).toEqual({ kind: 'environment', environment: 'remote-box' })
    expect(withUpdate.result.runtime.updateStatus).toEqual({
      state: 'downloaded',
      version: '1.4.290'
    })

    callSpy.mockResolvedValueOnce({
      id: 'req-2',
      ok: true,
      result: makeRuntimeStatus(),
      _meta: { runtimeId: 'rt_cli_test' }
    })

    const withoutUpdate = await client.getCliStatus()
    expect(withoutUpdate.result.runtime).not.toHaveProperty('updateStatus')
  })
})
