import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { getRuntimeMetadataPath } from '#shared/remote-runtime/bootstrap/runtime-bootstrap'
import { main } from '../../index'

const handoff = [
  'orchestration',
  'send',
  '--from',
  'term_fixture',
  '--type',
  'handoff',
  '--subject',
  'Review',
  '--json'
]
const choice = ['--to', 'bot:docs', '--chat', 'new', '--model', 'sonnet']

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function invoke(profile: string, argv: string[]) {
  vi.stubEnv('ORCA_USER_DATA_PATH', profile)
  for (const variable of [
    'ORCA_ENVIRONMENT',
    'ORCA_PAIRING_CODE',
    'ORCA_REMOTE_PAIRING',
    'ORCA_AGENT_SESSION_ID',
    'ORCA_AGENT_LAUNCH_TOKEN',
    'ORCA_TERMINAL_HANDLE'
  ]) {
    vi.stubEnv(variable, undefined)
  }
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const exitCode = process.exitCode
  try {
    await main([...handoff, ...argv])
    return JSON.parse(String(log.mock.lastCall?.[0]))
  } finally {
    process.exitCode = exitCode
  }
}

// A missing runtime in this empty profile would give runtime_unavailable if the CLI tried to send.
test.each(
  [
    ['--to', 'bot:docs', '--chat', 'new', '--effort', 'high'],
    ['--to', 'bot:docs', '--model', 'sonnet'],
    ['--to', 'bot:docs', '--chat', 'existing', '--model', 'sonnet'],
    ['--to', 'run:own', '--chat', 'new', '--model', 'sonnet'],
    [...choice, '--item', '7'],
    [...choice, '--on', 'server'],
    [...choice, '--on-client', 'desktop']
  ].map((args) => ({ args }))
)('refuses a launch override before connecting for $args', async ({ args }) => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-handoff-'))
  try {
    expect(await invoke(profile, args)).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
})

test('does not send a handoff to a runtime that would strip launch options', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca-handoff-'))
  const endpoint =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\orca-handoff-${randomUUID()}`
      : join(profile, 'rpc.sock')
  const requests: string[] = []
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    let pending = ''
    socket.on('data', (chunk: string) => {
      pending += chunk
      let newline: number
      while ((newline = pending.indexOf('\n')) !== -1) {
        const { id, method } = JSON.parse(pending.slice(0, newline))
        pending = pending.slice(newline + 1)
        requests.push(method)
        socket.write(
          `${JSON.stringify({
            id,
            ok: true,
            result: { capabilities: ['orchestration.contract.v1'] },
            _meta: { runtimeId: 'old-runtime' }
          })}\n`
        )
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(endpoint, resolve))
  try {
    await writeFile(
      getRuntimeMetadataPath(profile),
      JSON.stringify({
        runtimeId: 'old-runtime',
        pid: process.pid,
        authToken: 'fixture',
        startedAt: 1,
        transports: [{ kind: process.platform === 'win32' ? 'named-pipe' : 'unix', endpoint }]
      })
    )
    expect(await invoke(profile, choice)).toMatchObject({
      ok: false,
      error: { code: 'incompatible_runtime', data: { requestSent: false } }
    })
    expect(requests).toEqual(['status.get', 'status.get'])
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(profile, { recursive: true, force: true })
  }
})
