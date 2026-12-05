import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import { getRuntimeMetadataPath } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { RuntimeClient } from '../../../runtime/client'
import { main } from '../../../index'
import {
  closeAdmittedEnvironmentStore,
  useInlineEnvironmentStoreForCli
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store-execution'
import { runReleaseStuck, type ReleaseStuckDeps } from './release-stuck-handler'

type Request = {
  id: string
  method: string
  params?: Record<string, unknown>
  orchestrationRequestId?: string
}

const workers = ['ctx_a', 'ctx_b', 'ctx_c'].map((dispatchId) => ({
  dispatchId,
  workerState: 'succeeded',
  terminalState: 'release_unknown',
  projection: { host: { kind: 'local', id: 'local' }, liveness: { verdict: 'unverifiable' } }
}))

let cleanup: (() => Promise<void>) | undefined
afterEach(async () => {
  vi.unstubAllEnvs()
  await cleanup?.()
  cleanup = undefined
})

/** A runtime on a real socket; `release` answers workerRelease, or returns undefined to never reply. */
async function startRuntime(release: (request: Request) => Record<string, unknown> | undefined) {
  const profile = await mkdtemp(join(tmpdir(), 'orca-release-stuck-'))
  const windows = process.platform === 'win32'
  const endpoint = windows
    ? `\\\\.\\pipe\\orca-release-stuck-${randomUUID()}`
    : join(profile, 'runtime.sock')
  const runtimeId = 'release-stuck-runtime'
  const calls: Request[] = []
  const server: Server = createServer((socket) => {
    socket.setEncoding('utf8')
    let input = ''
    socket.on('data', (chunk: string) => {
      input += chunk
      if (!input.endsWith('\n')) {
        return
      }
      const request: Request = JSON.parse(input)
      calls.push(request)
      const reply = (body: Record<string, unknown>) =>
        socket.end(`${JSON.stringify({ id: request.id, ...body, _meta: { runtimeId } })}\n`)
      if (request.method === 'status.get') {
        reply({
          ok: true,
          result: { runtimeId, capabilities: [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY] }
        })
      } else if (request.method === 'orchestration.workerList') {
        reply({
          ok: true,
          result: { workers, counts: {}, page: { hasMore: false, nextCursor: null, total: 3 } }
        })
      } else if (request.method === 'orchestration.workerShow') {
        const dispatch = String(request.params?.dispatch)
        reply({
          ok: true,
          result: {
            worker: { state: 'succeeded' },
            projection: workers[0].projection,
            terminalResource: { releaseState: 'unknown', ownerDispatchId: dispatch },
            observation: { status: 'missing' }
          }
        })
      } else if (request.method === 'orchestration.workerRelease') {
        const answer = release(request)
        if (answer !== undefined) {
          reply(answer)
        }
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
      runtimeId,
      pid: process.pid,
      authToken: 'fixture',
      startedAt: 1,
      transports: [{ kind: windows ? 'named-pipe' : 'unix', endpoint }]
    }),
    { mode: 0o600 }
  )
  cleanup = async () => {
    server.close()
    await rm(profile, { recursive: true, force: true })
  }
  return { profile, calls }
}

function captureDeps(): {
  deps: ReleaseStuckDeps
  out: string[]
  exitCode: () => number | undefined
} {
  const out: string[] = []
  let code: number | undefined
  return {
    out,
    exitCode: () => code,
    deps: {
      signals: { on: () => {}, off: () => {} },
      now: () => 0,
      newRequestId: randomUUID,
      stdout: async (text) => {
        out.push(text)
      },
      stderr: (text) => out.push(text),
      stderrIsTTY: false,
      closeEnvironmentStore: async () => {},
      exit: () => {},
      setExitCode: (value) => {
        code = value
      }
    }
  }
}

// Waits out a real 1 s client timeout over a socket, and transforms the client graph.
test('a real client timeout stops the run with its request id and no retry hint for the bulk command', async () => {
  const runtime = await startRuntime(() => undefined)
  // The real client records this argv as the recovery command; none of it may reach the output.
  const client = new RuntimeClient(runtime.profile, 1_000, null, null, 'orca', [
    'orchestration',
    'worker-release-stuck',
    '--yes',
    '--json'
  ])
  for (const json of [true, false]) {
    const capture = captureDeps()
    await runReleaseStuck(
      {
        flags: new Map<string, string | boolean>([
          ['yes', true],
          ...(json ? [['json', true] as const] : [])
        ]),
        getClient: () => client,
        json
      },
      capture.deps
    )
    const text = capture.out.join('')
    expect(text).not.toMatch(/retry-request|originalCommand|Orchestration mutation request ID/)
    expect(capture.exitCode()).toBe(1)
    if (json) {
      const result = JSON.parse(text).result
      const sent = runtime.calls.filter((call) => call.method === 'orchestration.workerRelease')
      expect(sent).toHaveLength(1)
      expect(result.stoppedBy).toBe('release_unresolved')
      expect(result.unresolved).toEqual([
        { dispatchId: 'ctx_a', requestId: sent[0].orchestrationRequestId }
      ])
    }
  }
}, 120_000)

// Loads the whole CLI entry graph, which is slow to transform on loaded runners.
test('the CLI entry writes exactly one JSON document on success, failures and refusals', async () => {
  const runtime = await startRuntime((request) =>
    request.params?.dispatch === 'ctx_b'
      ? { ok: false, error: { code: 'dispatch_inactive', message: 'inactive' } }
      : { ok: true, result: { state: 'released', processAction: 'none' } }
  )
  vi.stubEnv('ORCA_USER_DATA_PATH', runtime.profile)
  for (const name of [
    'ORCA_ENVIRONMENT',
    'ORCA_PAIRING_CODE',
    'ORCA_REMOTE_PAIRING',
    'ORCA_TERMINAL_HANDLE'
  ]) {
    vi.stubEnv(name, '')
    delete process.env[name]
  }
  const written: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mock accepts the (chunk, callback) overload this command uses; write's other overloads are never called here.
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(((
    chunk: string,
    done?: () => void
  ) => {
    written.push(String(chunk))
    done?.()
    return true
  }) as typeof process.stdout.write)
  const log = vi
    .spyOn(console, 'log')
    .mockImplementation((value: unknown) => written.push(`${String(value)}\n`))
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  // As the real entry does, once per process, before any client reads the environment store.
  useInlineEnvironmentStoreForCli()
  try {
    const runs: [string[], number, string | null][] = [
      [['orchestration', 'worker-release-stuck', '--json'], 0, null],
      [['orchestration', 'worker-release-stuck', '--yes', '--json'], 1, null],
      [['orchestration', 'worker-release-stuck', '--limit', '0', '--json'], 1, 'invalid_argument'],
      [
        [
          'orchestration',
          'worker-release-stuck',
          '--pairing-code',
          '<paste code>',
          '--expect-paired',
          '--yes',
          '--json'
        ],
        1,
        'target_placeholder'
      ]
    ]
    for (const [argv, expectedExit, stoppedBy] of runs) {
      written.length = 0
      process.exitCode = undefined
      await main(argv, process.cwd())
      const documents = written.join('').trim()
      const document: { result: { stoppedBy: string | null; phase: string } } =
        JSON.parse(documents)
      expect(document.result.stoppedBy).toBe(stoppedBy)
      expect(process.exitCode ?? 0).toBe(expectedExit)
    }
  } finally {
    await closeAdmittedEnvironmentStore()
    write.mockRestore()
    log.mockRestore()
    error.mockRestore()
    process.exitCode = undefined
  }
  const released = runtime.calls.filter((call) => call.method === 'orchestration.workerRelease')
  expect(released.map((call) => call.params?.dispatch)).toEqual(['ctx_a', 'ctx_b', 'ctx_c'])
}, 120_000)
