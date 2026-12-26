import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, test, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { getRuntimeMetadataPath } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { RuntimeClient } from '../../runtime/client'
import { attachMutationRecovery } from '../../runtime/connection/client-error-recovery'
import {
  RuntimeClientError,
  RuntimeConnectionLostError,
  RuntimeRpcFailureError
} from '../../runtime/connection/types'
import { ORCHESTRATION_WORKER_LAUNCH_HANDLER } from './worker-launch-handler'
import { reconcileWorkerStartTimeout } from './worker-start-timeout'

test('a lost worker-start reply returns the original receipt without another start', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-worker-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-worker-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'worker-test-runtime'
  const receipt = { dispatchId: 'dispatch:original', taskId: 'task:original', state: 'ready' }
  const calls: {
    id: string
    method: string
    orchestrationRequestId?: string
    params?: { request?: string }
  }[] = []
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const request: (typeof calls)[number] = JSON.parse(input)
      calls.push(request)
      const reply = (result: unknown) => {
        const output = JSON.stringify({ id: request.id, ok: true, result, _meta: { runtimeId } })
        socket.end(`${output}\n`)
      }
      switch (request.method) {
        case 'status.get':
          reply({ capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY] })
          break
        case 'orchestration.workerStart':
          // The host accepted the start but the client never received its reply.
          vi.advanceTimersByTime(60_000)
          break
        case 'orchestration.requestShow':
          reply({
            requestId: calls.find((call) => call.method === 'orchestration.workerStart')
              ?.orchestrationRequestId,
            method: 'orchestration.workerStart',
            state: 'completed',
            receipt
          })
          break
        default:
          socket.destroy()
      }
    })
  })
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    server.listen(endpoint)
    await once(server, 'listening')
    await writeFile(
      getRuntimeMetadataPath(profile),
      JSON.stringify({
        runtimeId,
        pid: process.pid,
        authToken: 'fixture',
        startedAt: Date.now(),
        transports: [{ kind: windows ? 'named-pipe' : 'unix', endpoint }]
      }),
      { mode: 0o600 }
    )
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const client = new RuntimeClient(profile, 1_000, null, null)
    const flags = new Map<string, string | boolean>([
      ['agent', 'codex'],
      ['task', receipt.taskId],
      ['from', 'term_fixture'],
      ['timeout-ms', '1'],
      ['full', true]
    ])
    await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
      flags,
      client,
      cwd: profile,
      json: true
    })

    expect(calls.map(({ method }) => method)).toEqual([
      'status.get',
      'orchestration.workerStart',
      'orchestration.requestShow'
    ])
    const requestId = calls[1]?.orchestrationRequestId
    expect(requestId).toEqual(expect.any(String))
    expect(calls[2]?.params).toEqual({ request: requestId })
    expect(calls[2]?.orchestrationRequestId).toBeUndefined()
    expect(JSON.parse(output.mock.calls[0]?.[0])).toMatchObject({ result: receipt })
  } finally {
    vi.useRealTimers()
    output.mockRestore()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(profile, { recursive: true })
  }
})

test('a paired server completed receipt is not returned as a local start', async () => {
  const receipt = { dispatchId: 'dispatch:remote', taskId: 'task:remote', state: 'ready' }
  const client = new RuntimeClient(tmpdir(), 1_000, null, null)
  vi.spyOn(client, 'call').mockResolvedValue({
    id: 'show-1',
    ok: true,
    result: {
      requestId: 'request-1',
      method: 'orchestration.workerStart',
      state: 'completed',
      receipt
    },
    _meta: { runtimeId: 'local-runtime' }
  })
  const error = new RuntimeClientError('runtime_timeout', 'timed out', {
    orchestrationRequestId: 'request-1',
    server: 'paired-server'
  })
  await expect(
    reconcileWorkerStartTimeout(client, new Map([['on', 'paired-server']]), error)
  ).resolves.toBeUndefined()
})

const INVALID_DEPS_MESSAGE =
  'Invalid --deps: must be a JSON array of task IDs, e.g. \'["task_..."]\''

async function runWorkerStartWithDeps(deps: string) {
  const calls: { method: string; params?: unknown }[] = []
  const call = vi.fn(async (method: string, params?: unknown) => {
    calls.push({ method, params })
    return {
      id: 'start',
      ok: true,
      result: { dispatchId: 'dispatch_x', taskId: 'task_x', state: 'ready' },
      _meta: { runtimeId: 'test' }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker-start reads only isRemote and call().
  const client = { isRemote: false, call } as unknown as RuntimeClient
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    const outcome = await Promise.resolve(
      ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['task', 'task_1234567890ab'],
          ['from', 'term_fixture'],
          ['deps', deps]
        ]),
        client,
        cwd: tmpdir(),
        json: true
      })
    ).then(
      () => 'ran',
      (error: unknown) => error
    )
    return { outcome, calls }
  } finally {
    output.mockRestore()
  }
}

describe('orchestration worker-start --deps validation', () => {
  it.each([
    ['a bare task ID', 'task_1234567890ab'],
    ['malformed JSON', '["task_1234567890ab"'],
    ['non-string entries', '["task_1234567890ab", 42]']
  ])('rejects %s before any RPC', async (_name, deps) => {
    const { outcome, calls } = await runWorkerStartWithDeps(deps)

    expect(outcome).toBeInstanceOf(RuntimeClientError)
    expect(outcome).toMatchObject({ code: 'invalid_argument', message: INVALID_DEPS_MESSAGE })
    expect(calls).toEqual([])
  })

  it.each([
    ['a JSON array', '["task_1234567890ab"]'],
    ['a PowerShell 5.1 quote-stripped array', '[task_1234567890ab]']
  ])('forwards %s after local validation', async (_name, deps) => {
    const { outcome, calls } = await runWorkerStartWithDeps(deps)

    expect(outcome).toBe('ran')
    expect(calls).toEqual([
      {
        method: 'orchestration.workerStart',
        params: expect.objectContaining({ deps })
      }
    ])
  })
})

const LOST = ['remote_runtime_unavailable', 'Remote Orca runtime stopped responding.'] as const
const RECEIPT = { dispatchId: 'dispatch:original', taskId: 'task:original', state: 'ready' }

async function startLosingReply(
  lost: RuntimeClientError,
  shown: { state: string; receipt: unknown },
  on?: string
) {
  const request = randomUUID()
  const client = new RuntimeClient(tmpdir(), 1_000, null, null)
  const call = vi.spyOn(client, 'call').mockImplementation(async (method) => {
    if (method === 'orchestration.workerStart') {
      throw attachMutationRecovery(lost, request)
    }
    return {
      id: 'show',
      ok: true,
      result: { requestId: request, method: 'orchestration.workerStart', ...shown },
      _meta: { runtimeId: 'r' }
    }
  })
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    const failure: unknown = await Promise.resolve(
      ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['agent', 'codex'],
          ['task', RECEIPT.taskId],
          ['from', 'term_fixture'],
          ['worktree', 'new-top-level'],
          ['full', true],
          ...(on ? [['on', on] as const] : [])
        ]),
        client,
        cwd: tmpdir(),
        json: true
      })
    ).then(
      () => undefined,
      (error: unknown) => error
    )
    const calls = call.mock.calls.map(([method, params]) => ({ method, params }))
    return { request, failure, calls, printed: output.mock.calls.map(([line]) => line) }
  } finally {
    output.mockRestore()
  }
}

test('a worker-start that lost its own connection to the host finds the original receipt', async () => {
  const { failure, printed } = await startLosingReply(new RuntimeConnectionLostError(...LOST), {
    state: 'completed',
    receipt: RECEIPT
  })

  expect(failure).toBeUndefined()
  expect(JSON.parse(printed[0])).toMatchObject({ result: RECEIPT })
})

test.each([
  ['unconfirmed once the server completed it', 'completed', RECEIPT, {}],
  [
    'unconfirmed and names the worker the server accepted',
    'pending',
    { accepted: { dispatchId: RECEIPT.dispatchId } },
    { dispatchId: RECEIPT.dispatchId }
  ]
])(
  'a forwarded worker-start whose server connection was lost stays %s',
  async (_, state, receipt, named) => {
    const lost = new RuntimeRpcFailureError({
      id: 'start',
      ok: false,
      error: { code: LOST[0], message: LOST[1], data: { server: 'srv' } }
    })
    const { request, failure, calls, printed } = await startLosingReply(
      lost,
      { state, receipt },
      'srv'
    )

    expect(failure).toMatchObject({
      code: LOST[0],
      data: { orchestrationRequestId: request, server: 'srv', ...named }
    })
    expect(calls).toContainEqual({
      method: 'orchestration.requestShow',
      params: { request, on: 'srv' }
    })
    expect(calls.map(({ method }) => method)).not.toContain('orchestration.workerRetain')
    expect(printed).toEqual([])
  }
)
