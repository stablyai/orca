import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_START_FORK_CURRENT_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { parseArgs } from '../../arguments/args'
import { ORCHESTRATION_WORKER_COMMAND_SPECS } from '../../specs/orchestration-worker-specs'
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

test('worker-start refuses a whitespace-only --spec without sending and keeps surrounding spaces on real text', async () => {
  const client = new RuntimeClient(tmpdir(), 1_000, null, null)
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    id: 'start',
    ok: true,
    result: RECEIPT,
    _meta: { runtimeId: 'r' }
  })
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await expect(
      ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['from', 'term_fixture'],
          ['spec', '   ']
        ]),
        client,
        cwd: tmpdir(),
        json: true
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Missing --spec or --spec-file'
    })
    expect(call).not.toHaveBeenCalled()

    await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
      flags: new Map<string, string | boolean>([
        ['from', 'term_fixture'],
        ['spec', '  build it  ']
      ]),
      client,
      cwd: tmpdir(),
      json: true
    })
    expect(call).toHaveBeenCalledWith(
      'orchestration.workerStart',
      expect.objectContaining({ spec: '  build it  ' })
    )

    call.mockClear()
    await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
      flags: new Map<string, string | boolean>([
        ['from', 'term_fixture'],
        ['task', RECEIPT.taskId],
        ['spec', '']
      ]),
      client,
      cwd: tmpdir(),
      json: true
    })
    expect(call).toHaveBeenCalledWith(
      'orchestration.workerStart',
      expect.objectContaining({ task: RECEIPT.taskId })
    )
  } finally {
    output.mockRestore()
  }
})

test('worker-start refuses an empty or blank --item, --for or --agent before sending', async () => {
  const client = new RuntimeClient(tmpdir(), 1_000, null, null)
  const call = vi.spyOn(client, 'call').mockImplementation(async (method) => {
    if (method === 'status.get') {
      return {
        id: 'status',
        ok: true,
        result: { capabilities: [ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY] },
        _meta: { runtimeId: 'r' }
      }
    }
    return {
      id: 'start',
      ok: true,
      result: RECEIPT,
      _meta: { runtimeId: 'r' }
    }
  })
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  const run = (extra: (readonly [string, string | boolean])[]) =>
    ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
      flags: new Map<string, string | boolean>([
        ['task', RECEIPT.taskId],
        ['from', 'term_fixture'],
        ['full', true],
        ...extra
      ]),
      client,
      cwd: tmpdir(),
      json: true
    })

  try {
    for (const flag of ['item', 'for', 'agent']) {
      for (const value of ['', '   ']) {
        call.mockClear()
        await expect(run([[flag, value]])).rejects.toThrow(`Missing value for --${flag}`)
        expect(call.mock.calls.map(([method]) => method)).not.toContain('orchestration.workerStart')
        expect(call.mock.calls.map(([method]) => method)).not.toContain('status.get')
      }
    }

    call.mockClear()
    await expect(
      run([
        ['model', 'gpt-5'],
        ['item', '   ']
      ])
    ).rejects.toThrow('Missing value for --item')
    expect(call.mock.calls.map(([method]) => method)).not.toContain('orchestration.workerStart')

    call.mockClear()
    await run([])
    expect(call).toHaveBeenCalledWith(
      'orchestration.workerStart',
      expect.objectContaining({ task: RECEIPT.taskId })
    )

    call.mockClear()
    await run([
      ['item', '7'],
      ['for', 'q_1'],
      ['agent', 'codex'],
      ['model', 'gpt-5'],
      ['effort', 'high'],
      ['setup', 'skip'],
      ['name', 'worker-a']
    ])
    expect(call).toHaveBeenCalledWith(
      'orchestration.workerStart',
      expect.objectContaining({
        task: RECEIPT.taskId,
        origin: 'bot-item:7',
        forQuestion: 'q_1',
        agent: 'codex',
        model: 'gpt-5',
        effort: 'high',
        setup: 'skip',
        name: 'worker-a'
      })
    )
  } finally {
    output.mockRestore()
  }
})

test('worker-start --fork-current parses cleanly, gates on host capability, and forwards forkCurrent', async () => {
  const parsed = parseArgs(
    [
      'orchestration',
      'worker-start',
      '--agent',
      'codex',
      '--worktree',
      'current',
      '--fork-current',
      '--spec',
      'Reproduce the failure'
    ],
    [['orchestration', 'worker-start']],
    ORCHESTRATION_WORKER_COMMAND_SPECS
  )
  expect(parsed.commandPath).toEqual(['orchestration', 'worker-start'])
  expect(parsed.flags.get('fork-current')).toBe(true)
  expect(parsed.flags.get('spec')).toBe('Reproduce the failure')

  const client = new RuntimeClient(tmpdir(), 1_000, null, null)
  let capabilities: string[] = []
  const call = vi.spyOn(client, 'call').mockImplementation(async (method) => {
    if (method === 'status.get') {
      return {
        id: 'status',
        ok: true,
        result: { capabilities },
        _meta: { runtimeId: 'r' }
      }
    }
    return {
      id: 'start',
      ok: true,
      result: RECEIPT,
      _meta: { runtimeId: 'r' }
    }
  })
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    // Rejects a string value passed to boolean --fork-current before hitting the host.
    await expect(
      ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['from', 'orca_session_id:22222222-2222-4222-8222-222222222222'],
          ['fork-current', 'other'],
          ['spec', 'Reproduce']
        ]),
        client,
        cwd: tmpdir(),
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(call).not.toHaveBeenCalled()

    // Older host without the capability is refused before orchestration.workerStart is sent.
    await expect(
      ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
        flags: new Map<string, string | boolean>([
          ['from', 'orca_session_id:22222222-2222-4222-8222-222222222222'],
          ['agent', 'codex'],
          ['worktree', 'current'],
          ['fork-current', true],
          ['spec', 'Reproduce']
        ]),
        client,
        cwd: tmpdir(),
        json: true
      })
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(call.mock.calls.map(([method]) => method)).toEqual(['status.get'])

    // Capable host receives forkCurrent: true.
    call.mockClear()
    capabilities = [ORCHESTRATION_WORKER_START_FORK_CURRENT_RUNTIME_CAPABILITY]
    await ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
      flags: new Map<string, string | boolean>([
        ['from', 'orca_session_id:22222222-2222-4222-8222-222222222222'],
        ['agent', 'codex'],
        ['worktree', 'current'],
        ['fork-current', true],
        ['spec', 'Reproduce']
      ]),
      client,
      cwd: tmpdir(),
      json: true
    })
    expect(call).toHaveBeenCalledWith(
      'orchestration.workerStart',
      expect.objectContaining({
        agent: 'codex',
        worktree: 'current',
        forkCurrent: true,
        spec: 'Reproduce'
      })
    )
  } finally {
    output.mockRestore()
  }
})
