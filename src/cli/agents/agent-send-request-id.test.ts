import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { mkdtemp, rm, rmdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_REPLAY_ONLY_RETRY_RUNTIME_CAPABILITY
} from '../../shared/orchestration/orchestration-runtime-capabilities'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { RuntimeClient } from '../runtime/client'
import { AGENT_SEND_WAIT_HANDLERS } from './agent-send-wait'

it('leaves a caller-keyed send unsent when a replacement runtime cannot honor its ID', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-agent-send-request-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-agent-send-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const metadataPath = getRuntimeMetadataPath(profile)
  let runtimeId = 'original'
  const statusRuntimes: string[] = []
  const sendRuntimes: string[] = []
  const writeMetadata = () => {
    writeFileSync(
      metadataPath,
      JSON.stringify({
        runtimeId,
        pid: process.pid,
        authToken: 'fixture',
        startedAt: 1_796_169_600_000,
        transports: [{ kind: windows ? 'named-pipe' : 'unix', endpoint }]
      }),
      { mode: 0o600 }
    )
  }
  const server = createServer((socket) => {
    const connectedRuntime = runtimeId
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      const newline = input.indexOf('\n')
      if (newline === -1) {
        return
      }
      const request: { id: string; method: string } = JSON.parse(input.slice(0, newline))
      input = input.slice(newline + 1)
      const meta = { id: request.id, _meta: { runtimeId: connectedRuntime } }
      if (request.method === 'agent.send') {
        sendRuntimes.push(connectedRuntime)
        socket.end(
          `${JSON.stringify({ ...meta, ok: false, error: { code: 'unexpected_send', message: 'Unexpected send' } })}\n`
        )
        return
      }
      statusRuntimes.push(connectedRuntime)
      const capabilities: string[] = [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY]
      if (connectedRuntime === 'original') {
        capabilities.push(ORCHESTRATION_REPLAY_ONLY_RETRY_RUNTIME_CAPABILITY)
        runtimeId = 'replacement'
        writeMetadata()
      }
      socket.write(`${JSON.stringify({ ...meta, ok: true, result: { capabilities } })}\n`)
    })
  })

  try {
    server.listen(endpoint)
    await once(server, 'listening')
    writeMetadata()
    const client = new RuntimeClient(profile, 2_000, null, null)
    await client.call('status.get')
    const flags = new Map<string, string | boolean>([
      ['id', 'orca_session_id:5807a696-04c0-4f11-82e6-8ade28793ee6'],
      ['text', 'Pause here'],
      ['request-id', '6f1c2a9e-3b7d-4c51-9a0e-2d8f4b6c1e77']
    ])
    await expect(
      AGENT_SEND_WAIT_HANDLERS['agent send']({ flags, client, cwd: profile, json: true })
    ).rejects.toMatchObject({
      code: 'incompatible_runtime',
      data: { requestSent: false, effectsApplied: false }
    })
    expect(statusRuntimes).toEqual(['original', 'replacement'])
    expect(sendRuntimes).toEqual([])
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(metadataPath, { force: true })
    await rmdir(profile)
  }
})
