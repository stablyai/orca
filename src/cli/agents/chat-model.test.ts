import { afterEach, expect, it, vi } from 'vitest'
import { chatModelHandler } from './chat-model'

const SESSION = '3540ecf3-47c3-4876-b825-81bf5d6b3595'
const levels = (...values: string[]) => values.map((value) => ({ value, label: value }))
const claudeListing = {
  origin: 'probe',
  fetchedAt: 1,
  models: [
    { id: 'claude-opus-5-5', label: 'Opus', isDefault: true, efforts: levels('high', 'xhigh') },
    { id: 'claude-sonnet-5-5', label: 'Sonnet', isDefault: false, efforts: levels('low', 'high') }
  ]
}

type Answer = (params: Record<string, unknown>) => unknown

function host(agent: string, answers: Record<string, Answer>) {
  const all: Record<string, Answer> = {
    'agent.read': () => ({ kind: 'chat', agent, entries: [], limited: false }),
    'agentSession.history': () => ({ page: { fence: 4 } }),
    ...answers
  }
  const call = vi.fn(
    async (method: string, params: Record<string, unknown>, _options?: unknown) => {
      const answer = all[method]
      if (!answer) {
        throw new Error(`unexpected ${method}`)
      }
      return { id: 'rpc-1', ok: true, result: answer(params), _meta: { runtimeId: 'runtime-1' } }
    }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only call and isRemote
  return { call, client: { call, isRemote: false } as never }
}

function run(client: never, flags: [string, string][]) {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  return chatModelHandler({
    flags: new Map<string, string | boolean>([['session', SESSION], ...flags]),
    client,
    cwd: '/',
    json: true
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

it("lists another agent's models for the chat's workspace, not under the chat's own session", async () => {
  const { call, client } = host('codex', {
    'agent.show': () => ({ kind: 'chat', places: [{ worktreeId: 'repo-1::/work/app' }] }),
    // The chat's session belongs to its current agent's host, which lists no other agent.
    'agentSession.modelCatalog': (params) =>
      params.sessionId === undefined ? claudeListing : { origin: 'unknown' },
    'agentSession.send': () => ({ ok: true, value: { clientMessageId: 'message-1', queued: true } })
  })

  await run(client, [
    ['agent', 'claude'],
    ['model', 'claude-opus-5-5'],
    ['effort', 'xhigh'],
    ['text', 'Continue from here.']
  ])
  expect(call).toHaveBeenCalledWith(
    'agentSession.modelCatalog',
    { agent: 'claude', worktree: 'id:repo-1::/work/app', waitForListing: true },
    expect.anything()
  )
  const send = call.mock.calls.find(([method]) => method === 'agentSession.send')
  expect(send?.[1]).toMatchObject({
    targetSelection: {
      agent: 'claude',
      options: { model: 'claude-opus-5-5', effort: 'xhigh' }
    }
  })
})

it("sets an effort the chat's own list hasn't reported, once its agent's listing offers it", async () => {
  const { call, client } = host('claude', {
    'agentSession.options': () => ({
      models: [
        {
          id: 'claude-opus-5-5',
          label: 'Opus',
          isDefault: true,
          efforts: [],
          effortsKnown: false
        }
      ],
      current: { model: 'claude-opus-5-5' }
    }),
    'agentSession.modelCatalog': () => claudeListing,
    'agentSession.setOption': () => ({ ok: true, value: {} })
  })

  await run(client, [['effort', 'xhigh']])
  expect(call).toHaveBeenCalledWith(
    'agentSession.modelCatalog',
    { agent: 'claude', sessionId: SESSION, waitForListing: true },
    expect.anything()
  )
  const writes = call.mock.calls.filter(([method]) => method === 'agentSession.setOption')
  expect(writes.map(([, params]) => [params.key, params.value])).toEqual([['effort', 'xhigh']])
})
