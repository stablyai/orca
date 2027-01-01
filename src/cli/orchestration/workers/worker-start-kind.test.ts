import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { INHERITED_ORCA_IDENTITY_ENV_KEYS } from '../../../main/pty/host-env/inherited-orca-identity-env'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_START_KIND_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { getRuntimeMetadataPath } from '#shared/remote-runtime/bootstrap/runtime-bootstrap'
import { main } from '../../index'

type Frame = { id: string; method: string; params?: unknown }
type Reply = { result: unknown } | { error: { code: string; message: string; data?: unknown } }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseFrame(input: string): Frame | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(input)
  } catch {
    return null
  }
  if (!isRecord(parsed) || typeof parsed.id !== 'string' || typeof parsed.method !== 'string') {
    return null
  }
  return { id: parsed.id, method: parsed.method, params: parsed.params }
}

const RUNTIME_ID = 'worker-start-kind-test-runtime'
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
let savedEnv: NodeJS.ProcessEnv
let frames: Frame[] = []
let capabilities: string[] = []

function reply(socket: Socket, frame: Frame, answer: Reply): void {
  const body =
    'result' in answer
      ? { id: frame.id, ok: true, result: answer.result, _meta: { runtimeId: RUNTIME_ID } }
      : { id: frame.id, ok: false, error: answer.error, _meta: { runtimeId: RUNTIME_ID } }
  socket.end(`${JSON.stringify(body)}\n`)
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-worker-start-kind-'))
  profile = join(root, 'profile')
  await mkdir(profile, { mode: 0o700 })
  const endpoint =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\orca-worker-start-kind-${randomUUID()}`
      : join(profile, 'runtime.sock')
  server = createServer((socket) => {
    socket.on('error', () => {})
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const frame = parseFrame(input)
      if (!frame) {
        socket.destroy()
        return
      }
      frames.push(frame)
      if (frame.method === 'status.get') {
        reply(socket, frame, { result: { capabilities } })
      } else if (frame.method === 'orchestration.workerStart') {
        reply(socket, frame, {
          result: { dispatchId: 'dispatch_1', taskId: 'task_1', state: 'ready' }
        })
      } else {
        socket.destroy()
      }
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
  frames = []
  capabilities = []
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

async function runWorkerStart(
  argv: string[],
  options: { hostCapabilities?: string[] } = {}
): Promise<{ output: string; frames: Frame[]; exitCode: number | undefined }> {
  capabilities = [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY, ...(options.hostCapabilities ?? [])]
  const output: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    output.push(String(line))
  })
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  process.exitCode = undefined
  try {
    await main(['orchestration', 'worker-start', ...argv], profile)
  } finally {
    log.mockRestore()
    error.mockRestore()
  }
  const exitCode = process.exitCode
  process.exitCode = undefined
  return { output: output.join('\n'), frames: frames.slice(), exitCode }
}

it('forwards --kind reviewer to a host that supports worker roles', async () => {
  const { output, frames, exitCode } = await runWorkerStart(
    [
      '--agent',
      'codex',
      '--spec',
      'Review the redirect fix',
      '--from',
      'term_coord',
      '--kind',
      'reviewer',
      '--json'
    ],
    { hostCapabilities: [ORCHESTRATION_WORKER_START_KIND_RUNTIME_CAPABILITY] }
  )
  const starts = frames.filter((frame) => frame.method === 'orchestration.workerStart')
  expect(starts).toHaveLength(1)
  expect(starts[0]?.params).toMatchObject({ kind: 'reviewer' })
  expect(exitCode).toBeUndefined()
  expect(JSON.parse(output)).toMatchObject({
    ok: true,
    result: { dispatchId: 'dispatch_1', taskId: 'task_1', state: 'ready' }
  })
})

it('refuses --kind reviewer on a host that does not advertise worker roles', async () => {
  const { output, frames, exitCode } = await runWorkerStart([
    '--agent',
    'codex',
    '--spec',
    'Review the redirect fix',
    '--from',
    'term_coord',
    '--kind',
    'reviewer',
    '--json'
  ])
  expect(exitCode).toBe(1)
  expect(frames.some((frame) => frame.method === 'orchestration.workerStart')).toBe(false)
  expect(JSON.parse(output)).toMatchObject({
    ok: false,
    error: { code: 'incompatible_runtime' }
  })
})

it('starts without a role on a host that does not advertise worker roles', async () => {
  const { output, frames, exitCode } = await runWorkerStart([
    '--agent',
    'codex',
    '--spec',
    'Ship the schema fields',
    '--from',
    'term_coord',
    '--json'
  ])
  const starts = frames.filter((frame) => frame.method === 'orchestration.workerStart')
  expect(starts).toHaveLength(1)
  expect(starts[0]?.params).not.toHaveProperty('kind')
  expect(exitCode).toBeUndefined()
  expect(JSON.parse(output)).toMatchObject({ ok: true, result: { state: 'ready' } })
})

it('refuses an unknown worker-start --kind before any request', async () => {
  const { output, frames, exitCode } = await runWorkerStart([
    '--agent',
    'codex',
    '--spec',
    'Review the redirect fix',
    '--from',
    'term_coord',
    '--kind',
    'approver',
    '--json'
  ])
  expect(frames).toEqual([])
  expect(exitCode).toBe(1)
  expect(JSON.parse(output)).toMatchObject({
    ok: false,
    error: { code: 'invalid_argument' }
  })
})
