import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ORCA_AGENT_SESSION_TOOL_TOKEN_ENV,
  ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV
} from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { DISPATCH_CAPABILITY_ENV } from '#shared/orchestration/dispatch-capability'
import { ORCHESTRATION_RUNTIME_CAPABILITIES } from '#shared/orchestration/orchestration-runtime-capabilities'
import { getRuntimeMetadataPath } from '#shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  DISPATCH_WORKER_CALLER_PARAMS,
  DISPATCH_WORKER_METHODS
} from '../../main/runtime/rpc/callers/dispatch-worker-methods'
import { runCliMain } from '../cli-main'

// It runs outside its agent's sandbox with arguments the agent chose, so it must never send the owner's token.
const OWNER_TOKEN = 'owner-token-of-this-orca'

let profile: string
let server: Server
let received: string
let hangsUpOn: string | undefined

beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'orca-as-worker-'))
  received = ''
  hangsUpOn = undefined
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-as-worker-${randomUUID()}`
    : join(profile, 'runtime.sock')
  server = createServer((socket) => {
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      received += chunk
      if (input.endsWith('\n')) {
        const { id, method }: { id: string; method: string } = JSON.parse(input)
        if (method === hangsUpOn) {
          socket.destroy()
          return
        }
        const result = { capabilities: ORCHESTRATION_RUNTIME_CAPABILITIES }
        socket.end(`${JSON.stringify({ id, ok: true, result, _meta: { runtimeId: 'r' } })}\n`)
      }
    })
  })
  server.listen(endpoint)
  await once(server, 'listening')
  await writeFile(
    getRuntimeMetadataPath(profile),
    JSON.stringify({
      runtimeId: 'r',
      pid: process.pid,
      authToken: OWNER_TOKEN,
      startedAt: 1,
      transports: [{ kind: windows ? 'named-pipe' : 'unix', endpoint }]
    }),
    { mode: 0o600 }
  )
  await writeFile(join(profile, 'secret'), 'text-the-sandbox-hides')
  vi.stubEnv('ORCA_USER_DATA_PATH', profile)
  vi.stubEnv('CLAUDE_JOB_DIR', '')
  vi.stubEnv('ORCA_CODEX_ISOLATE', '')
  vi.stubEnv(ORCA_AGENT_SESSION_TOOL_TOKEN_ENV, '')
  vi.stubEnv(ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV, '')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = 0
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await rm(profile, { recursive: true })
})

const asWorker = (...args: string[]) => runCliMain(['orchestration', 'as-worker', ...args], profile)

it("sends the worker's credential, and never the owner's token or another worker's", async () => {
  vi.stubEnv(DISPATCH_CAPABILITY_ENV, 'dcap_mine')
  // A shell can name another Orca and its own agent: an ordinary command would ask as the owner who it is.
  vi.stubEnv('ORCA_ENVIRONMENT', 'elsewhere')
  vi.stubEnv('ORCA_AGENT_LAUNCH_TOKEN', 'launch')
  await asWorker('send', '--subject', 'half way', '--from', 'term_named')
  expect(received).toContain('"authToken":"dcap_mine"')
  expect(received).toContain('half way')
  // Orca refuses it if that is another worker.
  expect(received).toContain('"from":"term_named"')
  expect(received).not.toContain(OWNER_TOKEN)

  received = ''
  for (const notMine of ['', OWNER_TOKEN]) {
    vi.stubEnv(DISPATCH_CAPABILITY_ENV, notMine)
    await asWorker('send', '--subject', 'x')
  }
  // Many terminals' commands run in one service, whose credential and pane are those of the worker who started it.
  vi.stubEnv(DISPATCH_CAPABILITY_ENV, 'dcap_of_another')
  vi.stubEnv('ORCA_PANE_KEY', 'tab-a:leaf-a')
  vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'session-b')
  for (const [name, value] of [
    ['CLAUDE_JOB_DIR', 'a-background-job'],
    ['ORCA_CODEX_ISOLATE', '0'],
    [ORCA_AGENT_SESSION_TOOL_TOKEN_ENV, 'a-chat'],
    [ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV, 'antigravity']
  ]) {
    vi.stubEnv(name, value)
    await asWorker('send', '--subject', 'x')
    vi.stubEnv(name, '')
  }
  expect(received).toBe('')
})

it('sends nothing that the runtime refuses a worker', async () => {
  vi.stubEnv(DISPATCH_CAPABILITY_ENV, 'dcap_mine')
  vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
  for (const args of [
    ['send', '--subject', 'x', '--type', 'worker_done', '--dispatch-id', 'ctx_1', '--body', 'x'],
    ['ask', '--question', 'x', '--options', 'a,b'],
    ['check', '--unread', '--types', 'status'],
    ['reply', '--id', 'msg_1', '--body', 'x'],
    ['task-update', '--note', 'x'],
    ['request-show', '--request', randomUUID()]
  ]) {
    await asWorker(...args)
  }
  const calls: { method: string; params?: object }[] = received
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  expect(new Set(calls.map(({ method }) => method))).toEqual(
    new Set(DISPATCH_WORKER_METHODS.keys())
  )
  for (const { method, params = {} } of calls) {
    const known = [...DISPATCH_WORKER_METHODS.get(method)!.takes, ...DISPATCH_WORKER_CALLER_PARAMS]
    expect(known, method).toEqual(expect.arrayContaining(Object.keys(params)))
  }
})

it('names a command its sandbox lets out when the reply to a report is lost', async () => {
  vi.stubEnv(DISPATCH_CAPABILITY_ENV, 'dcap_mine')
  vi.stubEnv('ORCA_CLI_COMMAND', '/opt/orca/bin/orca')
  hangsUpOn = 'orchestration.taskUpdate'
  await asWorker('task-update', '--note', 'x')
  const said = vi.mocked(console.log).mock.calls.join()
  // Asked without as-worker, Orca answers its owner that no such request is recorded.
  expect(said).toContain('as-worker request-show --request')
  expect(said).not.toContain('/opt/orca/bin')
})

it('takes nothing beyond a report: no file, recipient, other Orca or other command', async () => {
  vi.stubEnv(DISPATCH_CAPABILITY_ENV, 'dcap_mine')
  const secret = join(profile, 'secret')
  for (const args of [
    ['send', '--subject', 'x', '--body-file', secret],
    ['send', '--subject', 'x', '--file', secret],
    ['send', '--subject', 'x', '--to', 'dispatch:other'],
    ['send', '--subject', 'x', '--on', 'elsewhere'],
    ['send', '--subject', 'x', '--environment', 'elsewhere'],
    ['reply', '--id', 'msg_1', '--body-file', secret],
    ['task-update', '--note-file', secret],
    // Read by no handler, the name of another worker would go unseen.
    ['check', '--from', 'term_named'],
    ['send', '--subject', 'x', '--terminal', 'term_named'],
    ['worker-start', '--spec', 'x', '--agent', 'claude']
  ]) {
    await asWorker(...args)
  }
  expect(received).toBe('')
})
