import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { INHERITED_ORCA_IDENTITY_ENV_KEYS } from '../../../main/pty/host-env/inherited-orca-identity-env'
import { ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { RETRY_REQUEST_ID_GUIDANCE } from '#shared/orchestration/orchestration-retry-request-id'
import type { WorkerReleaseResult } from '#shared/orchestration/workers/orchestration-worker-view-results'
import { getRuntimeMetadataPath } from '#shared/remote-runtime/bootstrap/runtime-bootstrap'
import { main } from '../../index'
import { formatWorkerRelease } from './worker-output'

// Drives the real CLI entry point against a scripted runtime socket. Imports only symbols that
// exist before the fix, so the same file runs at the base to show which cases the fix changes.

type Frame = {
  id: string
  method: string
  params?: unknown
  orchestrationRequestId?: string
}
type Reply =
  | { result: unknown }
  | { error: { code: string; message: string; data?: unknown } }
  | 'close'
type Script = Partial<Record<string, (frame: Frame) => Reply>>
type Log = ['out' | 'err', string][]

const RUNTIME_ID = 'full-output-test-runtime'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EXPLICIT_ID = '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b'
const RELEASE_TARGET = 'orchestration.workerRelease'
const RETAIN_TARGET = 'orchestration.workerRetain'
const STOP_TARGET = 'orchestration.workerStop'
const MODES: readonly (readonly string[])[] = [[], ['--json'], ['--full'], ['--full', '--json']]
const CLEARED_ENV = [
  ...INHERITED_ORCA_IDENTITY_ENV_KEYS,
  'ORCA_RUNTIME_SOURCE_ID',
  'ORCA_RUNTIME_SOURCE_INCARNATION',
  'ORCA_RUNTIME_SOURCE_PROFILE_PATH',
  'ORCA_DEV_CLI_INVOCATION',
  'ORCA_DEV_REPO_ROOT',
  'HERMES_SESSION_ID',
  'HERMES_SESSION_CHAT_ID'
]

let root: string | undefined
let profile: string
let server: Server | undefined
let script: Script = {}
let frames: Frame[] = []
let savedEnv: NodeJS.ProcessEnv
let hermesHome: string

function reply(socket: Socket, frame: Frame, answer: Reply): void {
  if (answer === 'close') {
    socket.end()
    return
  }
  const body =
    'result' in answer
      ? { id: frame.id, ok: true, result: answer.result, _meta: { runtimeId: RUNTIME_ID } }
      : { id: frame.id, ok: false, error: answer.error, _meta: { runtimeId: RUNTIME_ID } }
  socket.end(`${JSON.stringify(body)}\n`)
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-full-'))
  profile = join(root, 'profile')
  await mkdir(profile, { mode: 0o700 })
  const endpoint =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\orca-full-${randomUUID()}`
      : join(profile, 'runtime.sock')
  server = createServer((socket) => {
    // A client that drops mid-frame must not crash the fixture.
    socket.on('error', () => {})
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const frame = parseFrame(input)
      frames.push(frame)
      const handler =
        script[frame.method] ??
        (frame.method === 'status.get'
          ? () => ({ result: { capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY] } })
          : undefined)
      if (!handler) {
        socket.destroy()
        return
      }
      reply(socket, frame, handler(frame))
    })
  })
  server.listen(endpoint)
  await once(server, 'listening')
  await writeFile(
    getRuntimeMetadataPath(profile),
    JSON.stringify({
      runtimeId: RUNTIME_ID,
      pid: process.pid,
      authToken: 'fixture',
      startedAt: 1_700_000_000_000,
      transports: [{ kind: process.platform === 'win32' ? 'named-pipe' : 'unix', endpoint }]
    }),
    { mode: 0o600 }
  )
})

afterAll(async () => {
  const listening = server
  if (listening) {
    await new Promise<void>((resolve) => listening.close(() => resolve()))
  }
  if (root) {
    await rm(root, { recursive: true, force: true })
  }
})

beforeEach(async () => {
  savedEnv = { ...process.env }
  for (const key of CLEARED_ENV) {
    delete process.env[key]
  }
  process.env.ORCA_USER_DATA_PATH = profile
  process.env.ORCA_CLI_CWD = profile
  process.env.ORCA_CLI_COMMAND = 'orca'
  // A fresh home per case: the caller check must never read the real ~/.hermes.
  if (!root) {
    throw new Error('runtime fixture did not start')
  }
  hermesHome = await mkdtemp(join(root, 'hermes-'))
  process.env.HERMES_HOME = hermesHome
  script = {}
  frames = []
})

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) {
      delete process.env[key]
    }
  }
  Object.assign(process.env, savedEnv)
  vi.restoreAllMocks()
  process.exitCode = undefined
})

async function run(argv: string[]) {
  const log: Log = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    log.push(['out', String(line)])
  })
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    log.push(['err', String(line)])
  })
  process.exitCode = undefined
  const start = frames.length
  try {
    await main(['orchestration', ...argv], profile)
  } finally {
    vi.restoreAllMocks()
  }
  const exitCode = process.exitCode
  process.exitCode = undefined
  const sent = frames.slice(start).map((frame) => ({
    frameId: frame.id,
    method: frame.method,
    params: frame.params,
    requestId: frame.orchestrationRequestId
  }))
  const out = log.filter(([stream]) => stream === 'out').map(([, line]) => line)
  const err = log.filter(([stream]) => stream === 'err').map(([, line]) => line)
  return {
    log,
    out,
    err,
    exitCode,
    probes: sent.filter((frame) => frame.method === 'status.get'),
    trades: sent.filter((frame) => frame.method === 'agentSession.toolCaller'),
    targets: sent.filter((frame) => frame.method.startsWith('orchestration.')),
    sent,
    json: () => parseRecord(out.join('\n'))
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseRecord(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text)
  if (!isRecord(value)) {
    throw new Error(`expected a JSON object: ${text}`)
  }
  return value
}

function parseFrame(text: string): Frame {
  const value = parseRecord(text)
  if (typeof value.id !== 'string' || typeof value.method !== 'string') {
    throw new Error(`unexpected runtime frame: ${text}`)
  }
  return {
    id: value.id,
    method: value.method,
    params: value.params,
    orchestrationRequestId:
      typeof value.orchestrationRequestId === 'string' ? value.orchestrationRequestId : undefined
  }
}

function at(value: unknown, ...path: string[]): unknown {
  let current = value
  for (const key of path) {
    current = isRecord(current) ? current[key] : undefined
  }
  return current
}

function receiptReply(result: unknown): Reply {
  return { result }
}

function expectStdoutBeforeStderr(log: Log): void {
  const lastOut = log.map(([stream]) => stream).lastIndexOf('out')
  const firstErr = log.findIndex(([stream]) => stream === 'err')
  expect(lastOut).toBeGreaterThanOrEqual(0)
  expect(firstErr).toBeGreaterThan(lastOut)
}

const releaseUnknown: WorkerReleaseResult = {
  dispatchId: 'd1',
  state: 'release_unknown',
  processAction: 'none',
  archive: { source: 'archive-1', status: 'captured' },
  lastError: 'line A\nline B',
  recovery: 'Inspect with worker-show, then retry without --retry-request.'
}

describe('worker release and keep-open returned failures', () => {
  for (const [command, target] of [
    ['worker-release', RELEASE_TARGET],
    ['worker-keep-open', RETAIN_TARGET],
    ['worker-retain', RETAIN_TARGET]
  ] as const) {
    for (const mode of MODES) {
      it(`${command} ${mode.join(' ') || 'text'}: exits 1, ok:false, one stderr line`, async () => {
        script[target] = () => receiptReply(releaseUnknown)
        const result = await run([command, '--dispatch', 'd1', ...mode])

        expect(result.exitCode).toBe(1)
        expect(result.err).toEqual(['error: release_unknown: line A'])
        expect(result.targets.map(({ method, params }) => ({ method, params }))).toEqual([
          { method: target, params: { dispatch: 'd1' } }
        ])
        expect(result.probes).toHaveLength(1)
        expect(result.trades).toHaveLength(0)
        expectStdoutBeforeStderr(result.log)
        if (mode.includes('--json')) {
          expect(result.json().ok).toBe(false)
        }
        if (mode.length === 2) {
          // The whole envelope survives; only the outcome flag changes.
          expect({ ...result.json(), ok: true }).toEqual({
            id: result.targets[0]?.frameId,
            ok: true,
            result: releaseUnknown,
            _meta: { runtimeId: RUNTIME_ID }
          })
        }
        if (mode.length === 1 && mode[0] === '--full') {
          expect(result.out.join('\n')).toBe(formatWorkerRelease(releaseUnknown))
        }
      })
    }
  }

  it('falls back to a dispatch-named message when lastError is absent', async () => {
    script[RELEASE_TARGET] = () => receiptReply({ ...releaseUnknown, lastError: undefined })
    const result = await run(['worker-release', '--dispatch', 'd1', '--full', '--json'])
    expect(result.err).toEqual(['error: release_unknown: Release of d1 is unconfirmed.'])
  })

  const settled: WorkerReleaseResult[] = [
    { dispatchId: 'd1', state: 'released', processAction: 'closed_agent_terminal', archive: null },
    { dispatchId: 'd1', state: 'already_released', processAction: 'none', archive: null },
    { dispatchId: 'd1', state: 'retained', processAction: 'none', archive: null },
    {
      dispatchId: 'd1',
      state: 'release_pending',
      processAction: 'none',
      archive: null,
      lastError: 'endpoint unavailable',
      recovery: 'recovery will retry'
    },
    {
      dispatchId: 'd1',
      state: 'released',
      processAction: 'none',
      archive: null,
      lastError: 'could not apply the confirmed release to the home projection',
      recovery: 'Inspect with worker-show.'
    }
  ]
  for (const receipt of settled) {
    it(`leaves ${receipt.state}${receipt.lastError ? ' with lastError' : ''} a success in full modes`, async () => {
      script[RELEASE_TARGET] = () => receiptReply(receipt)
      const text = await run(['worker-release', '--dispatch', 'd1', '--full'])
      expect(text.exitCode).toBeUndefined()
      expect(text.err).toEqual([])
      expect(text.out.join('\n')).toBe(formatWorkerRelease(receipt))
      const json = await run(['worker-release', '--dispatch', 'd1', '--full', '--json'])
      expect(json.exitCode).toBeUndefined()
      expect(json.err).toEqual([])
      expect(json.json()).toMatchObject({ ok: true, result: receipt })
    })
  }
})

describe('worker-stop returned failures', () => {
  const base = { dispatchId: 'd1', alreadySettled: false, processAction: 'none' }
  const cases = [
    {
      name: 'stop_unknown takes precedence over helper failures',
      receipt: {
        ...base,
        state: 'stop_unknown',
        lastError: 'stop not proven\nsecond line',
        helpers: [{ dispatchId: 'h1', creatorDispatchId: 'd1', outcome: 'unconfirmed' }],
        helperStopError: 'helpers unreachable'
      },
      err: 'error: stop_unknown: stop not proven'
    },
    {
      name: 'stop_unknown without lastError uses the fallback',
      receipt: { ...base, state: 'stop_unknown' },
      err: 'error: stop_unknown: Stop of d1 is unconfirmed.'
    },
    {
      name: 'stop_unknown with a null lastError uses the fallback',
      receipt: { ...base, state: 'stop_unknown', lastError: null },
      err: 'error: stop_unknown: Stop of d1 is unconfirmed.'
    },
    {
      name: 'an unconfirmed helper',
      receipt: {
        ...base,
        state: 'stopped',
        helpers: [{ dispatchId: 'h1', creatorDispatchId: 'd1', outcome: 'unconfirmed' }]
      },
      err: 'error: helper_stop_unknown: Could not confirm that helpers h1 stopped; check worker-show for each.'
    },
    {
      name: 'a nonempty helperStopError',
      receipt: { ...base, state: 'stopped', helperStopError: 'x\ny' },
      err: 'error: helper_stop_unknown: x'
    }
  ]
  for (const { name, receipt, err } of cases) {
    for (const mode of MODES) {
      it(`${name} (${mode.join(' ') || 'text'})`, async () => {
        script[STOP_TARGET] = () => receiptReply(receipt)
        const result = await run(['worker-stop', '--dispatch', 'd1', ...mode])
        expect(result.exitCode).toBe(1)
        expect(result.err).toEqual([err])
        expect(result.targets).toHaveLength(1)
        expectStdoutBeforeStderr(result.log)
        if (mode.includes('--json')) {
          expect(result.json().ok).toBe(false)
        }
        if (mode.length === 2) {
          expect(result.json()).toMatchObject({
            id: result.targets[0]?.frameId,
            result: receipt,
            _meta: { runtimeId: RUNTIME_ID }
          })
        }
      })
    }
  }

  it('keeps an empty helperStopError a success', async () => {
    script[STOP_TARGET] = () => receiptReply({ ...base, state: 'stopped', helperStopError: '' })
    for (const mode of MODES) {
      const result = await run(['worker-stop', '--dispatch', 'd1', ...mode])
      expect(result.exitCode).toBeUndefined()
      expect(result.err).toEqual([])
      if (mode.includes('--json')) {
        expect(result.json().ok).toBe(true)
      }
    }
  })

  it('keeps warnings and kept-open or starting helpers a success', async () => {
    script[STOP_TARGET] = () =>
      receiptReply({
        ...base,
        state: 'stopped',
        warning: 'worker exited on its own',
        helperWarning: 'older host',
        helpers: [
          { dispatchId: 'h1', creatorDispatchId: 'd1', outcome: 'kept_open', keptOpenBy: 'd1' },
          { dispatchId: 'h2', creatorDispatchId: 'd1', outcome: 'starting' }
        ]
      })
    for (const mode of MODES) {
      const result = await run(['worker-stop', '--dispatch', 'd1', ...mode])
      expect(result.exitCode).toBeUndefined()
      expect(result.err).toEqual([])
      if (mode.includes('--json')) {
        expect(result.json().ok).toBe(true)
      }
    }
  })
})

describe('host text on the stderr line', () => {
  // Paired-host text can carry ESC and bare CR; stderr must show them escaped, never raw.
  const hostile = '\x1b[31mred\x1b[0m\rspoof\r\nsecond line'
  const escaped = '\\x1b[31mred\\x1b[0m\\x0dspoof'
  for (const mode of MODES) {
    it(`escapes a release lastError (${mode.join(' ') || 'text'})`, async () => {
      script[RELEASE_TARGET] = () => receiptReply({ ...releaseUnknown, lastError: hostile })
      const result = await run(['worker-release', '--dispatch', 'd1', ...mode])
      expect(result.exitCode).toBe(1)
      expect(result.err).toEqual([`error: release_unknown: ${escaped}`])
      expect(result.err.join('')).not.toContain('\x1b')
      expect(result.err.join('')).not.toContain('\r')
      if (mode.includes('--json')) {
        expect(result.json().ok).toBe(false)
      }
      if (mode.length === 2) {
        expect(result.json()).toMatchObject({ result: { lastError: hostile } })
      }
    })

    it(`escapes a helperStopError (${mode.join(' ') || 'text'})`, async () => {
      script[STOP_TARGET] = () =>
        receiptReply({
          dispatchId: 'd1',
          alreadySettled: false,
          processAction: 'none',
          state: 'stopped',
          helperStopError: hostile
        })
      const result = await run(['worker-stop', '--dispatch', 'd1', ...mode])
      expect(result.exitCode).toBe(1)
      expect(result.err).toEqual([`error: helper_stop_unknown: ${escaped}`])
    })
  }
})

describe('thrown errors on the concise stderr line', () => {
  it('escapes a line break in a host error code', async () => {
    script[RELEASE_TARGET] = () => ({
      error: { code: 'bad\nerror: forged', message: 'denied', data: { effectsApplied: false } }
    })
    for (const mode of [[], ['--json']]) {
      const result = await run(['worker-release', '--dispatch', 'd1', ...mode])
      expect(result.exitCode).toBe(1)
      expect(result.err).toEqual(['error: bad\\x0aerror: forged: denied'])
      expect(result.err.join('')).not.toContain('\n')
    }
  })

  it('cuts a CRLF message without a trailing carriage return', async () => {
    script[RELEASE_TARGET] = () => ({
      error: {
        code: 'forbidden',
        message: 'first part\r\nsecond part',
        data: { effectsApplied: false }
      }
    })
    const result = await run(['worker-release', '--dispatch', 'd1'])
    expect(result.exitCode).toBe(1)
    expect(result.err).toEqual(['error: forbidden: first part'])
  })
})

describe('request identity', () => {
  it('forwards an explicit retry ID once', async () => {
    script[RELEASE_TARGET] = () => receiptReply(releaseUnknown)
    const result = await run([
      'worker-release',
      '--dispatch',
      'd1',
      '--retry-request',
      EXPLICIT_ID,
      '--full',
      '--json'
    ])
    expect(result.targets).toHaveLength(1)
    expect(result.targets[0]?.requestId).toBe(EXPLICIT_ID)
    expect(result.targets[0]?.requestId).not.toBe(result.targets[0]?.frameId)
    expect(result.json().ok).toBe(false)
  })

  it('generates one durable ID distinct from the transport frame ID', async () => {
    script[RELEASE_TARGET] = () => receiptReply(releaseUnknown)
    const result = await run(['worker-release', '--dispatch', 'd1', '--full', '--json'])
    expect(result.targets).toHaveLength(1)
    expect(result.targets[0]?.requestId).toMatch(UUID)
    expect(result.targets[0]?.requestId).not.toBe(result.targets[0]?.frameId)
    expect(result.probes).toHaveLength(1)
    expect(result.trades).toHaveLength(0)
  })
})

describe('thrown errors keep the error shape', () => {
  for (const [name, argv, code] of [
    ['missing --dispatch', ['worker-release', '--full', '--json'], 'invalid_argument'],
    [
      'an unsupported flag',
      ['worker-release', '--dispatch', 'd1', '--from', 'x', '--full', '--json'],
      undefined
    ]
  ] as const) {
    it(`refuses ${name} before any request`, async () => {
      const result = await run([...argv])
      expect(result.exitCode).toBe(1)
      expect(result.sent).toEqual([])
      const output = result.json()
      expect(output.ok).toBe(false)
      expect(output).not.toHaveProperty('result')
      if (code) {
        expect(output).toMatchObject({ error: { code } })
      }
      expect(result.err).toEqual([])
    })
  }

  for (const command of ['worker-release', 'worker-keep-open', 'worker-retain', 'worker-stop']) {
    it(`${command} refuses a non-UUID retry ID with no frames`, async () => {
      const result = await run([
        command,
        '--dispatch',
        'd1',
        '--retry-request',
        'r1',
        '--full',
        '--json'
      ])
      expect(result.exitCode).toBe(1)
      expect(result.sent).toEqual([])
      expect(result.json()).toMatchObject({
        ok: false,
        error: { code: 'invalid_argument', message: RETRY_REQUEST_ID_GUIDANCE }
      })
      expect(result.json()).not.toHaveProperty('result')
      expect(result.err).toEqual([])
    })
  }

  it('refuses a bot tool with no session token before any request', async () => {
    await mkdir(join(hermesHome, 'orca-sessions'), { recursive: true })
    await writeFile(join(hermesHome, 'orca-sessions', 's1.json'), JSON.stringify({ orcaBot: '1' }))
    process.env.HERMES_SESSION_ID = 's1'
    const result = await run(['worker-release', '--dispatch', 'd1', '--full', '--json'])
    expect(result.exitCode).toBe(1)
    expect(result.sent).toEqual([])
    expect(result.json()).toMatchObject({
      ok: false,
      error: { code: 'session_tool_caller_missing' }
    })
    expect(result.json()).not.toHaveProperty('result')
    expect(result.err).toEqual([])
  })

  for (const [name, answer, code] of [
    ['ended', { result: { env: null } }, 'session_tool_caller_ended'],
    [
      'unavailable',
      { error: { code: 'runtime_error', message: 'no answer' } },
      'session_tool_caller_unavailable'
    ]
  ] as const) {
    it(`refuses an ${name} session caller after one token trade`, async () => {
      process.env.ORCA_AGENT_SESSION_TOOL_TOKEN = 'tok'
      script['agentSession.toolCaller'] = () => answer
      const result = await run(['worker-release', '--dispatch', 'd1', '--full', '--json'])
      expect(result.exitCode).toBe(1)
      expect(result.trades.map(({ params }) => params)).toEqual([{ token: 'tok' }])
      expect(result.targets).toEqual([])
      expect(result.probes).toEqual([])
      expect(result.json()).toMatchObject({ ok: false, error: { code } })
      expect(result.json()).not.toHaveProperty('result')
      expect(result.err).toEqual([])
    })
  }

  for (const code of ['forbidden', 'not_found']) {
    it(`passes a pre-effect ${code} denial through unchanged`, async () => {
      const error = { code, message: 'denied', data: { effectsApplied: false } }
      script[RELEASE_TARGET] = () => ({ error })
      const full = await run(['worker-release', '--dispatch', 'd1', '--full', '--json'])
      expect(full.exitCode).toBe(1)
      expect(full.targets).toHaveLength(1)
      expect(full.json()).toMatchObject({ ok: false, error })
      expect(full.json()).not.toHaveProperty('result')
      expect(full.err).toEqual([])
      const concise = await run(['worker-release', '--dispatch', 'd1', '--json'])
      expect(concise.targets).toHaveLength(1)
      expect(concise.json()).toEqual({ ok: false, error: expect.objectContaining({ code }) })
      expect(concise.err).toEqual([`error: ${code}: denied`])
    })
  }

  it('enriches an unflagged failure with the sent request ID', async () => {
    script[RELEASE_TARGET] = () => ({
      error: { code: 'dispatch_not_found', message: 'No dispatch d1.' }
    })
    const result = await run(['worker-release', '--dispatch', 'd1', '--full', '--json'])
    const requestId = result.targets[0]?.requestId
    expect(result.targets).toHaveLength(1)
    expect(requestId).toMatch(UUID)
    const output = result.json()
    expect(output).toMatchObject({
      ok: false,
      error: {
        code: 'dispatch_not_found',
        message: `No dispatch d1. Orchestration mutation request ID: ${requestId}.`,
        data: { orchestrationRequestId: requestId }
      }
    })
    expect(output).not.toHaveProperty('result')
    expect(result.err).toEqual([])
  })

  for (const explicit of [true, false]) {
    it(`reports an unknown outcome after the request was read (${explicit ? 'explicit' : 'generated'} ID)`, async () => {
      script[RELEASE_TARGET] = () => 'close'
      const result = await run([
        'worker-release',
        '--dispatch',
        'd1',
        ...(explicit ? ['--retry-request', EXPLICIT_ID] : []),
        '--full',
        '--json'
      ])
      const requestId = result.targets[0]?.requestId
      expect(result.targets).toHaveLength(1)
      expect(requestId).toEqual(explicit ? EXPLICIT_ID : expect.stringMatching(UUID))
      expect(result.exitCode).toBe(1)
      const output = result.json()
      expect(output).not.toHaveProperty('result')
      expect(output).toMatchObject({
        ok: false,
        error: {
          code: 'runtime_unavailable',
          message: expect.stringContaining('may already have taken effect'),
          data: {
            orchestrationRequestId: requestId,
            recovery: {
              disposition: 'outcome_unknown',
              queryCommand: [
                'orca',
                'orchestration',
                'request-show',
                '--request',
                requestId,
                '--json'
              ]
            }
          }
        }
      })
      const retry = at(output, 'error', 'data', 'recovery', 'retryCommand')
      expect(Array.isArray(retry)).toBe(true)
      const retryArgs: unknown[] = Array.isArray(retry) ? retry : []
      expect(retryArgs.slice(-2)).toEqual(['--retry-request', requestId])
      expect(retryArgs.filter((arg) => arg === '--retry-request')).toHaveLength(1)
      expect(result.err).toEqual([])
    })
  }

  it('reports a capability refusal as not sent', async () => {
    script['status.get'] = () => ({ result: { capabilities: [] } })
    const result = await run(['worker-release', '--dispatch', 'd1', '--full', '--json'])
    expect(result.exitCode).toBe(1)
    expect(result.targets).toEqual([])
    expect(result.probes).toHaveLength(1)
    const output = result.json()
    expect(at(output, 'error', 'code')).toBe('orchestration_migration_required')
    expect(at(output, 'error', 'data', 'recovery')).toBeUndefined()
    expect(output).not.toHaveProperty('result')
    expect(result.err).toEqual([])
  })
})

describe('full-output printer', () => {
  function deepFreeze<T>(value: T): T {
    if (value && typeof value === 'object') {
      for (const nested of Object.values(value)) {
        deepFreeze(nested)
      }
      Object.freeze(value)
    }
    return value
  }

  // Loaded here, not imported at the top, so the rest of the file still runs before the fix.
  async function printFull(...args: unknown[]): Promise<void> {
    const view: Record<string, unknown> = await import('../agent-view.js')
    const print = view.printFullOrchestrationResult
    expect(typeof print).toBe('function')
    if (typeof print === 'function') {
      print(...args)
    }
  }

  it('reports ok:false without mutating the frozen response', async () => {
    const response = deepFreeze({
      id: 'req',
      ok: true as const,
      result: { ...releaseUnknown, archive: { source: 'a', status: 's' } },
      _meta: { runtimeId: RUNTIME_ID }
    })
    const snapshot = structuredClone(response)
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => lines.push(String(line)))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await printFull(response, true, formatWorkerRelease, {
      code: 'release_unknown',
      message: 'line A'
    })
    expect(response).toEqual(snapshot)
    expect(JSON.parse(lines.join('\n'))).toEqual({ ...snapshot, ok: false })
  })

  it('keeps ok:true and exit 0 for an explicit exit-zero warning', async () => {
    const lines: string[] = []
    const errors: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => lines.push(String(line)))
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => errors.push(String(line)))
    await printFull(
      { id: 'req', ok: true, result: releaseUnknown, _meta: { runtimeId: RUNTIME_ID } },
      true,
      formatWorkerRelease,
      { code: 'w', message: 'm', level: 'warning', exitCode: 0 }
    )
    expect(JSON.parse(lines.join('\n')).ok).toBe(true)
    expect(process.exitCode).toBe(0)
    expect(errors).toEqual(['warning: w: m'])
  })
})

describe('worker-start --item open question hint', () => {
  it('prints linkedItem.openQuestion in default text, --full text, and --json receipts', async () => {
    const hint =
      'Item 7 stays Needs you while a question is open; if this work supersedes it, run `orca bot item set 7 --status in-progress`.'
    script['orchestration.workerStart'] = () =>
      receiptReply({
        dispatchId: 'ctx_open_ask',
        taskId: 'task_open_ask',
        state: 'ready',
        linkedItem: {
          number: 7,
          title: 'Draft release notes',
          chatTitle: 'Home Chat',
          openQuestion: hint
        }
      })

    const baseArgs = ['worker-start', '--item', '7', '--spec', 'Revise draft', '--from', 'term_1']
    const defaultText = await run(baseArgs)
    expect(defaultText.exitCode).toBeUndefined()
    expect(defaultText.out.join('\n')).toContain(
      `Linked to item 7 "Draft release notes" (owned by chat "Home Chat")\n${hint}`
    )

    const fullText = await run([...baseArgs, '--full'])
    expect(fullText.exitCode).toBeUndefined()
    expect(fullText.out.join('\n')).toContain(
      `Linked to item 7 "Draft release notes" (owned by chat "Home Chat")\n${hint}`
    )

    const jsonResult = await run([...baseArgs, '--json'])
    expect(jsonResult.exitCode).toBeUndefined()
    expect(at(jsonResult.json(), 'result', 'linkedItem', 'openQuestion')).toBe(hint)
  })
})
