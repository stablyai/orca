import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { CHAT_HANDLERS, parseChatCloseSessionIds } from './chat'

const A = '3540ecf3-47c3-4876-b825-81bf5d6b3595'
const B = '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e'
const C = '7a1f0c2e-1b3d-4e5f-8a9b-0c1d2e3f4a5b'

type Show = { kind: 'chat' | 'terminal'; states: string[] }

function fakeHost(shows: Record<string, Show | 'unknown'>, closeError?: RuntimeClientError) {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  const closed: string[] = []
  const methods: string[] = []
  vi.spyOn(client, 'call').mockImplementation((async (method: string, params: unknown) => {
    methods.push(method)
    const { id, sessionId } = params as { id?: string; sessionId?: string }
    if (method === 'agent.show') {
      const show = shows[id!]
      if (!show || show === 'unknown') {
        throw new RuntimeClientError('agent_unknown', `No agent ${id} on this Orca.`)
      }
      return {
        id: 'req_show',
        ok: true,
        result: {
          orcaSessionId: id,
          kind: show.kind,
          places: show.states.map((state) => ({ state }))
        },
        _meta: { runtimeId: 'rt_test' }
      }
    }
    if (closeError) {
      throw closeError
    }
    closed.push(sessionId!)
    return { id: 'req_close', ok: true, result: { ok: true }, _meta: { runtimeId: 'rt_test' } }
  }) as never)
  return { client, closed, methods }
}

async function run(
  client: RuntimeClient,
  session: string,
  opts: { json?: boolean; force?: boolean } = {}
) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const flags = new Map<string, string | boolean>([['session', session]])
  if (opts.force) {
    flags.set('force', true)
  }
  try {
    await CHAT_HANDLERS['chat close']!({ flags, client, cwd: '/', json: opts.json ?? false })
    return log.mock.calls.map((c) => String(c[0]))
  } finally {
    log.mockRestore()
  }
}

const priorExit = process.exitCode
afterEach(() => {
  process.exitCode = priorExit
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('strips the orca_session_id prefix and dedupes ids', () => {
  expect(parseChatCloseSessionIds(`orca_session_id:${A}, ${B},${A},`)).toEqual([A, B])
})

it('closes done chats, reports unknown ids as not found without closing, and exits 1', async () => {
  const { client, closed } = fakeHost({ [A]: { kind: 'chat', states: ['done'] } })
  const out = await run(client, `orca_session_id:${A},${B}`)
  expect(out).toEqual([`${A}: closed\n${B}: not found`])
  expect(closed).toEqual([A])
  expect(process.exitCode).toBe(1)
})

it('skips working and blocked chats unless --force', async () => {
  const shows: Record<string, Show> = {
    [A]: { kind: 'chat', states: ['working'] },
    [B]: { kind: 'chat', states: ['blocked'] }
  }
  const plain = fakeHost({ ...shows })
  expect(await run(plain.client, `${A},${B}`)).toEqual([
    `${A}: skipped (working)\n${B}: skipped (working)`
  ])
  expect(plain.closed).toEqual([])
  expect(process.exitCode).toBe(1)

  process.exitCode = undefined
  const forced = fakeHost({ ...shows })
  expect(await run(forced.client, `${A},${B}`, { force: true })).toEqual([
    `${A}: closed\n${B}: closed`
  ])
  expect(forced.closed).toEqual([A, B])
  expect(process.exitCode).toBeUndefined()
})

it('refuses to close the chat the command runs in unless --force', async () => {
  vi.stubEnv('ORCA_AGENT_SESSION_ID', A)
  const host = fakeHost({ [A]: { kind: 'chat', states: ['done'] } })
  const out = await run(host.client, A)
  expect(out[0]).toContain(`${A}: refused (this is the chat running this command`)
  expect(host.closed).toEqual([])

  const forced = fakeHost({ [A]: { kind: 'chat', states: ['done'] } })
  expect(await run(forced.client, A, { force: true })).toEqual([`${A}: closed`])
})

it('refuses a terminal agent id without closing', async () => {
  const host = fakeHost({ [C]: { kind: 'terminal', states: ['done'] } })
  expect((await run(host.client, C))[0]).toContain(`${C}: refused (not a chat`)
  expect(host.closed).toEqual([])
})

it('reports a runtime refusal per id', async () => {
  const host = fakeHost(
    { [A]: { kind: 'chat', states: ['done'] } },
    new RuntimeClientError('runtime_error', 'agent_session_busy')
  )
  expect(await run(host.client, A)).toEqual([`${A}: refused (agent_session_busy)`])
  expect(process.exitCode).toBe(1)
})

it('prints the standard envelope with a results array for --json', async () => {
  const { client } = fakeHost({ [A]: { kind: 'chat', states: ['done'] } })
  const out = await run(client, `${A},${B}`, { json: true })
  expect(JSON.parse(out[0]!)).toEqual({
    id: 'req_close',
    ok: true,
    result: {
      results: [
        { sessionId: A, status: 'closed' },
        { sessionId: B, status: 'not found' }
      ]
    },
    _meta: { runtimeId: 'rt_test' }
  })
})

it('stops with incompatible_runtime on the first reply from an older host', async () => {
  for (const code of ['method_not_found', 'structured_agent_session_unsupported']) {
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const call = vi.spyOn(client, 'call').mockRejectedValue(new RuntimeClientError(code, code))
    await expect(run(client, `${A},${B}`)).rejects.toMatchObject({ code: 'incompatible_runtime' })
    expect(call).toHaveBeenCalledTimes(1)
  }
})

it('rejects a --session that holds no ids', async () => {
  const { client, methods } = fakeHost({})
  await expect(run(client, ',,')).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(methods).toEqual([])
})
