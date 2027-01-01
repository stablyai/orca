import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { room } from '../../../../../bots/groups/bot-group-recovery.test-fixture'
import { runtimeBotGroups } from '../../../../../bots/groups/bot-group-runtime'
import { loadBotSubsystems } from '../../../../construction/bot-subsystems-slot'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import { OWNER_RPC_CALLER_SCOPE } from '../../../callers/rpc-caller-scope'
import { RpcDispatcher } from '../../../dispatcher'
import { BOT_GROUP_METHODS } from './bot-groups'

const liveSessions = new Set<string>()

vi.mock('../../../../../bots/chats/bot-chat-session', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  startBotSession: async (_runtime: unknown, _bot: unknown, input: { sessionId: string }) => {
    liveSessions.add(input.sessionId)
    return input.sessionId
  },
  requireStructuredHost: async () => ({ deps: { store: { readOnly: true } } })
}))

vi.mock('../../../../../bots/chats/bot-mail-chat', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  closeMemberChat: async (_runtime: unknown, member: { sessionId: string }) => {
    liveSessions.delete(member.sessionId)
  }
}))

// Finish startup before the test roster exists so item recovery never opens a bot's home.
beforeAll(async () => {
  await loadBotSubsystems()
})

const owner = { caller: LOCAL_CLI_RPC_CALLER, callerScope: OWNER_RPC_CALLER_SCOPE }
const params = {
  group: 'Release',
  title: '  Release   check ',
  requestId: '11aced4e-84b3-4281-8665-98127097f72c'
}

function host() {
  const runtime = new OrcaRuntimeService(null)
  const db = new OrchestrationDb(':memory:')
  runtime.parts.crew.setOrchestrationDb(db)
  onTestFinished(() => {
    liveSessions.clear()
    runtime.parts.bots.botChatTreeIndex?.dispose()
    runtime.parts.orchestration.stopOrchestrationFederationRelay()
    db.close()
  })
  const bots = ['scout', 'writer'].map((id) => makeTestBot({ id, name: id }))
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue(bots)
  const { store } = runtimeBotGroups(runtime)
  store.put({
    ...room('review'),
    members: bots.map(({ id }) => ({ botId: id, sessionId: `bot-group-member-${id}` }))
  })
  const rpc = new RpcDispatcher({ runtime, methods: BOT_GROUP_METHODS })
  const request = { id: 'r1', authToken: 't', method: 'bots.groups.createThread', params }
  return { db, store, rpc, request, runtime }
}

it('creates one named thread for concurrent retries and refuses a conflicting title', async () => {
  const { store, rpc, request } = host()
  const [first, retry] = await Promise.all([
    rpc.dispatch(request, owner),
    rpc.dispatch({ ...request, id: 'r2', params: { ...params, group: 'review' } }, owner)
  ])
  expect(
    await rpc.dispatch({ ...request, params: { ...params, title: 'Other' } }, owner)
  ).toMatchObject({ ok: false })
  const threads = store.get('review').threads
  expect(threads).toMatchObject([
    { title: 'Release check', members: [{ botId: 'scout' }, { botId: 'writer' }] }
  ])
  for (const reply of [first, retry]) {
    expect(reply.ok && reply.result).toEqual({
      groupId: 'review',
      threadId: threads?.[0].id,
      title: 'Release check'
    })
  }
})

it('replays only the original group ID after another group takes its name', async () => {
  const { store, rpc, request, runtime } = host()
  const first = await rpc.dispatch(request, owner)
  expect(first).toMatchObject({ ok: true, result: { groupId: 'review', title: 'Release check' } })
  store.put({ ...store.get('review'), name: 'Renamed' })
  store.put(room('other'))
  const before = store.list({ strict: true })
  const sessions = new Set(liveSessions)
  const changed = vi.spyOn(runtime.parts.bots, 'notifyBotGroupsChanged')
  const retry = (groupId: string) =>
    rpc.dispatch(
      { ...request, params: { groupId, title: params.title, requestId: params.requestId } },
      owner
    )

  expect(await retry('Release')).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
  const replay = await retry('review')
  expect(replay.ok && replay.result).toEqual(first.ok && first.result)
  expect(store.list({ strict: true })).toEqual(before)
  expect(liveSessions).toEqual(sessions)
  expect(changed).not.toHaveBeenCalled()
})

it('requires exactly one selector and never resolves a missing ID as a group name', async () => {
  const { store, rpc, request } = host()
  const fields = { title: params.title, requestId: params.requestId }
  const missingId = '55555555-5555-4555-8555-555555555555'
  store.put({ ...room('ops'), name: missingId })
  for (const selector of [{}, { groupId: missingId }, { groupId: 'ops', group: 'Release' }]) {
    expect(
      await rpc.dispatch({ ...request, params: { ...fields, ...selector } }, owner)
    ).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
  }
  expect(liveSessions.size).toBe(0)
  expect(
    await rpc.dispatch({ ...request, params: { ...fields, groupId: 'ops' } }, owner)
  ).toMatchObject({
    ok: true,
    result: { groupId: 'ops', title: 'Release check' }
  })
  expect(store.get('ops').threads).toHaveLength(1)
  expect(store.get('review').threads ?? []).toHaveLength(0)
})

it('rejects an unknown group without falling back to the only group', async () => {
  const { store, rpc, request } = host()
  const before = store.list({ strict: true })
  const missing = { ...request, params: { ...params, group: 'Release QA' } }
  expect(await rpc.dispatch(missing, owner)).toMatchObject({
    ok: false,
    error: { code: 'invalid_argument', message: expect.stringContaining('Release QA') }
  })
  expect(store.list({ strict: true })).toEqual(before)
  expect(liveSessions.size).toBe(0)
})

it.each(['ops', 'Operations'])(
  'targets only %s and excludes bots outside its roster',
  async (group) => {
    const { store, rpc, request } = host()
    const review = store.get('review')
    // Writer is available on the host but only belongs to Release.
    store.put({ ...room('ops'), name: 'Operations' })
    expect(await rpc.dispatch({ ...request, params: { ...params, group } }, owner)).toMatchObject({
      ok: true,
      result: { groupId: 'ops' }
    })
    expect(store.get('review')).toEqual(review)
    expect(store.get('ops').threads).toMatchObject([{ members: [{ botId: 'scout' }] }])
  }
)

it('refuses thread creation by agent chats, plugins and paired devices', async () => {
  const { store, rpc, request } = host()
  const refusal = {
    ok: false,
    error: { code: 'invalid_argument', message: expect.stringMatching(/owner.*local terminal/i) }
  }
  for (const transport of [
    { ...owner, plugin: { key: 'demo', name: 'Demo' } },
    { pairedDeviceId: 'other', clientKind: 'runtime', callerScope: OWNER_RPC_CALLER_SCOPE },
    { ...owner, callerScope: { kind: 'runtime-paired', grants: [] } },
    { ...owner, caller: { kind: 'local-cli', unconfirmed: true } }
  ] as const) {
    expect(await rpc.dispatch(request, transport)).toMatchObject(refusal)
  }
  for (const evidence of [
    { agentSessionId: '55555555-5555-4555-8555-555555555555' },
    { launchToken: 'worker' }
  ]) {
    expect(
      await rpc.dispatch({ ...request, orchestrationCompatibilityEvidence: evidence }, owner)
    ).toMatchObject(refusal)
  }
  expect(
    await rpc.dispatch(
      { ...request, method: 'bots.groups.newThread', params: { groupId: 'review' } },
      owner
    )
  ).toMatchObject({ ok: false })
  expect(store.get('review').threads ?? []).toHaveLength(0)
  expect(liveSessions.size).toBe(0)
})

it('reports a failed group write, closes the new sessions and allows a clean retry', async () => {
  const { db, store, rpc, request } = host()
  const before = store.get('review')
  db.db.exec(`CREATE TRIGGER reject_thread BEFORE UPDATE ON bot_groups
    BEGIN SELECT RAISE(ABORT, 'group write blocked'); END;`)
  expect(await rpc.dispatch(request, owner)).toMatchObject({
    ok: false,
    error: { code: 'runtime_error', message: expect.stringContaining('group write blocked') }
  })
  expect(store.get('review')).toEqual(before)
  expect(liveSessions.size).toBe(0)

  db.db.exec('DROP TRIGGER reject_thread')
  expect(await rpc.dispatch({ ...request, id: 'retry' }, owner)).toMatchObject({
    ok: true,
    result: { groupId: 'review', title: 'Release check' }
  })
  expect(store.get('review').threads).toHaveLength(1)
})

it('never guesses a destination when two groups share a name', async () => {
  const { store, rpc, request } = host()
  store.put(room('other'))
  expect(await rpc.dispatch(request, owner)).toMatchObject({
    ok: false,
    error: { code: 'invalid_argument' }
  })
  expect(store.list().flatMap((group) => group.threads ?? [])).toHaveLength(0)
})
