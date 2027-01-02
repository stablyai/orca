import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalApprovalItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { PermissionListResult } from '#shared/agent-conversations/agent-owner-control-contracts'
import { ORCA_SESSION_ADDRESS_PREFIX } from '#shared/agent-session/identity/orca-session-address-prefix'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_THREAD } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { mintAgentSessionOperationId } from '../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../rpc/dispatcher'
import { LazyRpcMethodLoader } from '../rpc/lazy-rpc-method-group'
import { DEFAULT_LAZY_RPC_METHOD_GROUPS } from '../rpc/methods/lazy-rpc-method-groups'
import type { RpcDispatchStreamingOptions } from '../rpc/dispatch/dispatcher-stream-options'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'
import { CHAT } from './agent-conversation-send-wait-turns.test-fixture'

const KEY = 'a'.repeat(64)
const HASH = createHash('sha256').update(KEY).digest('hex')
const TURN: AgentJournalItemIdentity = {
  provider: 'codex',
  threadId: HOST_TEST_THREAD,
  turnId: 'work',
  ordinal: 0
}
const PROMPT: AgentJournalItemIdentity = { ...TURN, ordinal: 2 }
const PROMPT_ID = agentJournalItemKey(PROMPT)
const BODY: AgentJournalApprovalItem = {
  kind: 'approval',
  title: 'Run rm -rf build?',
  detail: 'rm -rf build',
  options: [
    { id: 'once', label: 'Allow', intent: 'allow_once' },
    { id: 'session', label: 'Allow for session', intent: 'allow_always', sessionOnly: true },
    { id: 'no', label: 'Deny', intent: 'reject_once' }
  ],
  resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
}

const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined
let directory: string | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
    directory = undefined
  }
  vi.restoreAllMocks()
})

/** A value as it crosses the wire, for a reply or a partial stand-in. */
const wire = (value: unknown) => JSON.parse(JSON.stringify(value))

async function start(keyHash: string = HASH) {
  directory = mkdtempSync(join(tmpdir(), 'orca-owner-control-'))
  const current = await createQueuedMessageTestRig({ sessionId: CHAT })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const state = h.setup(false, null, join(directory, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.parts.bots.records, 'list').mockReturnValue([])
  vi.spyOn(state.runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    undefined
  )
  vi.spyOn(state.runtime.parts.host, 'getClientSettings').mockReturnValue(
    wire({ ownerControlKeyHash: keyHash })
  )
  vi.spyOn(state.runtime.parts.overview, 'getWorktreePs').mockResolvedValue(
    wire({
      worktrees: [
        {
          worktreeId: 'w1',
          displayName: 'demo-workspace',
          agents: [{ paneKey: chatPaneKey(CHAT), orcaSessionId: CHAT, state: 'blocked' }]
        }
      ],
      truncated: false
    })
  )
  const dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: AGENT_CONVERSATION_METHODS
  })
  let rpc = 0
  const call = (
    method: string,
    params: Record<string, unknown> = {},
    options: RpcDispatchStreamingOptions = { caller: { kind: 'local-cli' } },
    evidence?: { agentSessionId?: string; launchToken?: string }
  ) =>
    dispatcher.dispatch(
      {
        id: `rpc-${++rpc}`,
        authToken: 'test-token',
        method,
        params: { key: KEY, ...params },
        orchestrationCompatibilityEvidence: evidence
      },
      options
    )
  return { rig: current, call, state }
}

/** A running turn that asks for one approval. */
async function ask(current: QueuedMessageTestRig, body = BODY) {
  await current.workingSend()
  const events = current.providerEvents()
  events.appendItem(
    TURN,
    { kind: 'turn', turnId: 'work', state: 'running' },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  events.appendItem(PROMPT, body, {
    turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(TURN) }
  })
  await current.host.flushStreamedEvents(CHAT)
}

async function list(call: Awaited<ReturnType<typeof start>>['call']) {
  const response = await call('permission.list')
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  const result: PermissionListResult = wire(response.result)
  return result.permissions
}

const refusal = (message: RegExp) => ({
  ok: false,
  error: { message: expect.stringMatching(message) }
})

// Regression: `orca permission list` as the first call on a fresh app said "Unknown method".
it('loads the permission methods on a fresh app', async () => {
  const loader = new LazyRpcMethodLoader([], DEFAULT_LAZY_RPC_METHOD_GROUPS)
  expect((await loader.loadMethod('permission.list'))?.name).toBe('permission.list')
})

it('is off until a key is made, and takes only that key', async () => {
  const off = await start('')
  expect(await off.call('permission.list')).toMatchObject(refusal(/is off/))
  await rig?.dispose()
  h.cleanup()
  const on = await start()
  expect(await on.call('permission.list', { key: 'b'.repeat(64) })).toMatchObject(
    refusal(/not the one/)
  )
  expect(
    await on.call('permission.answer', { id: 'x', key: HASH, decision: 'deny' })
  ).toMatchObject(refusal(/not the one/))
})

it('refuses a paired device and the desktop bridge even with the key', async () => {
  const { call } = await start()
  const paired = await call(
    'permission.list',
    {},
    {
      caller: { kind: 'paired-device', deviceId: 'd1' },
      clientKind: 'runtime'
    }
  )
  expect(paired.ok).toBe(false)
  expect(await call('permission.list', {}, { caller: { kind: 'desktop' } })).toMatchObject(
    refusal(/only from a local program/)
  )
})

it('refuses an agent that names itself, even with the key', async () => {
  const { call } = await start()
  for (const evidence of [{ agentSessionId: CHAT }, { launchToken: 'agent-launch' }]) {
    expect(await call('permission.list', {}, undefined, evidence)).toMatchObject(
      refusal(/not from an agent/)
    )
  }
})

it('lists an open approval and allows it once', async () => {
  const { call, rig: current } = await start()
  await ask(current)
  const [prompt] = await list(call)
  expect(prompt).toMatchObject({
    orcaSessionId: CHAT,
    workspace: 'demo-workspace',
    toolInput: 'rm -rf build'
  })
  const answer = (id: string) => call('permission.answer', { id, decision: 'allow' })
  expect(await answer(`${prompt.id}0`)).toMatchObject(refusal(/No pending permission/))
  expect(await answer(prompt.id)).toMatchObject({ ok: true })
  const item = await current.journal(CHAT).reads.item(PROMPT_ID)
  expect(item?.body).toMatchObject({
    resolution: {
      state: 'resolved',
      selectedOptionId: 'once',
      resolvedBy: 'trusted-local:owner-control'
    }
  })
  expect(await answer(prompt.id)).toMatchObject(refusal(/No pending permission/))
  expect(await list(call)).toEqual([])
})

it('never lets an old ID answer a request that has changed', async () => {
  const { call, rig: current } = await start()
  await ask(current)
  const [old] = await list(call)
  current
    .providerEvents()
    .appendItem(
      PROMPT,
      { ...BODY, detail: 'rm -rf ~' },
      { turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(TURN) } }
    )
  await current.host.flushStreamedEvents(CHAT)
  expect(await call('permission.answer', { id: old.id, decision: 'allow' })).toMatchObject(
    refusal(/No pending permission/)
  )
  const [now] = await list(call)
  expect(now).toMatchObject({ toolInput: 'rm -rf ~' })
  expect(now.id).not.toBe(old.id)
})

it('leaves a person-only request for a person to allow, and may deny it', async () => {
  const { call, rig: current } = await start()
  await ask(current, { ...BODY, personOnly: true })
  const [{ id }] = await list(call)
  const answer = (decision: string) => call('permission.answer', { id, decision })
  expect(await answer('allow')).toMatchObject(refusal(/Only a person/))
  expect(await answer('allowForSession')).toMatchObject({ ok: false })
  expect(await answer('deny')).toMatchObject({ ok: true })
})

it('names a chat it cannot read and still answers the others', async () => {
  const { call, rig: current, state } = await start()
  await ask(current)
  // One chat under two addresses stands in for two; the first read of each command fails.
  const other = `${ORCA_SESSION_ADDRESS_PREFIX}${CHAT}`
  vi.mocked(state.runtime.parts.overview.getWorktreePs).mockResolvedValue(
    wire({
      worktrees: [
        {
          worktreeId: 'w1',
          displayName: 'demo-workspace',
          agents: [other, CHAT].map((orcaSessionId) => ({
            paneKey: chatPaneKey(CHAT),
            orcaSessionId,
            state: 'blocked'
          }))
        }
      ],
      truncated: false
    })
  )
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const read = vi.spyOn(current.host.reads, 'currentWorkAtRest')
  read.mockRejectedValueOnce(new Error('unreadable journal'))
  const listed = await call('permission.list')
  const result: PermissionListResult = wire(listed.ok && listed.result)
  expect(result.unreadableChats).toEqual([other])
  expect(result.permissions).toHaveLength(1)
  read.mockRejectedValueOnce(new Error('unreadable journal'))
  const [{ id }] = result.permissions
  expect(await call('permission.answer', { id, decision: 'deny' })).toMatchObject({ ok: true })
})

it('names a listed chat whose record cannot be found', async () => {
  const { call, state } = await start()
  const missing = 'claude_00000000_0000_4000_8000_000000000000'
  vi.mocked(state.runtime.parts.overview.getWorktreePs).mockResolvedValue(
    wire({
      worktrees: [
        {
          worktreeId: 'w1',
          displayName: 'demo-workspace',
          agents: [{ paneKey: chatPaneKey(CHAT), orcaSessionId: missing, state: 'blocked' }]
        }
      ],
      truncated: false
    })
  )
  const listed = await call('permission.list')
  expect(wire(listed.ok && listed.result)).toEqual({
    permissions: [],
    unreadableChats: [missing]
  })
})

it('fails an ID that someone else answered the same way', async () => {
  const { call, rig: current } = await start()
  await ask(current)
  const [{ id }] = await list(call)
  const mutations = current.host.mutations
  const real = mutations.respondToPrompt
  vi.spyOn(mutations, 'respondToPrompt').mockImplementationOnce(async (caller, input) => {
    // A person answers between this command's read and its answer.
    await real(
      { callerKey: 'desktop' },
      {
        ...input,
        // ast-grep-ignore: test-no-wall-clock -- the host rejects an operation id minted at a fixed time
        envelope: { ...input.envelope, clientOperationId: mintAgentSessionOperationId(Date.now()) }
      }
    )
    return real(caller, input)
  })
  expect(await call('permission.answer', { id, decision: 'allow' })).toMatchObject(
    refusal(/already answered/)
  )
})

it('answers once when the same ID is sent twice at once', async () => {
  const { call, rig: current } = await start()
  await ask(current)
  const [{ id }] = await list(call)
  const replies = await Promise.all(
    [1, 2].map(() => call('permission.answer', { id, decision: 'allow' }))
  )
  expect(replies.map((reply) => reply.ok).sort()).toEqual([false, true])
})
