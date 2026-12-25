import { randomUUID } from 'node:crypto'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_REQUIRED_COMMITS_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { RuntimeClient } from '../../runtime/client'
import { relayedWslRouteFor } from '../../runtime/connection/relayed-wsl-route-id'
import { RemoteRuntimeCompatGate } from '../../runtime/connection/remote-runtime-compat-gate'
import { sendRequest } from '../../runtime/connection/transport'
import { ORCHESTRATION_WORKER_LAUNCH_HANDLER } from './worker-launch-handler'

describe('CLI orchestration worker-start --require-commit', () => {
  afterEach(() => vi.restoreAllMocks())

  it('refuses a start on the transport socket when the recipient lacks commit verification', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-req-commit-'))
    const windows = process.platform === 'win32'
    if (!windows) {
      await chmod(dir, 0o700)
    }
    const endpoint = windows
      ? `\\\\.\\pipe\\orca-req-commit-${randomUUID()}`
      : join(dir, 'runtime.sock')
    const received: string[] = []
    const server = createServer((socket) => {
      let buffer = ''
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8')
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.trim()) {
            continue
          }
          const frame = JSON.parse(line) as { id: string; method: string }
          received.push(frame.method)
          if (frame.method === 'status.get') {
            socket.write(
              `${JSON.stringify({
                id: frame.id,
                ok: true,
                result: { capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY] },
                _meta: { runtimeId: 'older' }
              })}\n`
            )
          }
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(endpoint, resolve))
    try {
      const client = new RuntimeClient('/tmp/orca-unused', 1000, null, null)
      const capable = {
        capabilities: [
          ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
          ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY,
          ORCHESTRATION_WORKER_REQUIRED_COMMITS_RUNTIME_CAPABILITY
        ]
      }
      vi.spyOn(client, 'call').mockImplementation(async (method, params, options) => {
        if (method === 'status.get') {
          return { id: 'probe', ok: true, result: capable, _meta: { runtimeId: 'before' } }
        }
        if (method === 'orchestration.workerStart') {
          const response = await sendRequest(
            {
              runtimeId: 'older',
              pid: 1,
              startedAt: 0,
              authToken: 'tok',
              transports: [{ kind: windows ? 'named-pipe' : 'unix', endpoint }]
            },
            method,
            params,
            1000,
            undefined,
            undefined,
            { requestSelection: options?.requestSelection }
          )
          if (!response.ok) {
            throw new Error(response.error.message)
          }
          return response
        }
        throw new Error(`Unexpected method: ${method}`)
      })
      await expect(
        ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
          flags: new Map<string, string | boolean>([
            ['task', 'task_1'],
            ['retry-of', 'ctx_prev'],
            ['agent', 'claude'],
            ['from', 'term_coord'],
            ['model', 'sonnet'],
            ['require-commit', 'a'.repeat(40)]
          ]),
          client,
          cwd: process.cwd(),
          json: true
        })
      ).rejects.toMatchObject({
        code: 'incompatible_runtime',
        data: { requestSent: false, effectsApplied: false }
      })
      expect(received).toEqual(['status.get'])
    } finally {
      server.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('refuses a guarded start on a relayed WSL route before sending across separate sockets', async () => {
    const selector = 'relayed-wsl:windows:wsl%3AUbuntu'
    const gate = new RemoteRuntimeCompatGate('/tmp/orca-unused', null, relayedWslRouteFor(selector))
    const sent: string[] = []
    const client = new RuntimeClient('/tmp/orca-unused', 1000, null, selector)
    const status = {
      capabilities: [
        ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
        ORCHESTRATION_WORKER_REQUIRED_COMMITS_RUNTIME_CAPABILITY
      ]
    }
    const unexpectedSend = (m: string): Promise<never> => {
      sent.push(m)
      return Promise.reject(new Error(`Unexpected relay send: ${m}`))
    }
    vi.spyOn(client, 'call').mockImplementation(async (method, params, options) => {
      if (method !== 'orchestration.workerStart') {
        return { id: 'aux', ok: true, result: status, _meta: { runtimeId: 'wsl' } }
      }
      const response = await gate.send({
        method,
        params,
        timeoutMs: 1000,
        requestSelection: options?.requestSelection,
        connection: {
          endpoint: 'ws://relay.invalid',
          credential: { kind: 'token', deviceToken: 'c' },
          hostPublicKeyB64: 'k'
        },
        transport: {
          sendWebSocketRequest: (_conn, m) => unexpectedSend(m),
          sendWebSocketRequestWithStatusPreflight: (_conn, m) => unexpectedSend(m)
        }
      })
      if (!response.ok) {
        throw new Error(response.error.message)
      }
      return response
    })
    await expect(
      ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['task', 'task_1'],
          ['agent', 'claude'],
          ['from', 'term_coord'],
          ['require-commit', 'a'.repeat(40)]
        ]),
        client,
        cwd: process.cwd(),
        json: true
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      data: { requestSent: false }
    })
    expect(sent).toEqual([])
  })
})
