import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  AGY_HOST_SELECTION,
  type AgyChatNotMoved,
  type AgyPreparedLogin
} from '../../antigravity/agy-account-selection'
import { noteAgyDirectLoginChanged } from '../../antigravity/agy-direct-login-revision'
import { emitAntigravityChatAuthChanged } from '../../antigravity/antigravity-chat-auth-method'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestSendParams
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const SESSION = 'native-antigravity-session'
const PROMPT = 'session/prompt'
const CONFIG_OPTIONS = [
  {
    id: 'mode',
    category: 'mode',
    name: 'Permission mode',
    type: 'select' as const,
    currentValue: 'default',
    options: [{ value: 'default', name: 'Default' }]
  },
  {
    id: 'model',
    category: 'model',
    name: 'Model',
    type: 'select' as const,
    currentValue: 'gemini-4-neon',
    options: [{ value: 'gemini-4-neon', name: 'gemini-4-neon' }]
  }
]

const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  vi.useRealTimers()
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

async function openAntigravityChat(
  prepare: () => Promise<AgyPreparedLogin>,
  cfg?: { retry?: true; beforeSpawn?: (n: number) => void }
) {
  let spawns = 0
  const base = acpLaunchSpecFor('antigravity')!
  const spec = {
    ...base,
    resumePreference: 'resume' as const,
    account: { ...base.account, prepare },
    ...(cfg?.beforeSpawn && {
      processCwd: async ({ cwd }: { cwd: string }) => (cfg.beforeSpawn!(++spawns), cwd)
    })
  }
  const agents: AcpScriptedAgent[] = []
  let connects = 0
  let getHost: () => StructuredAgentSessionHost | undefined = () => undefined
  const launch = async (input?: {
    identity?: { providerHandle?: { nativeId: string } | null }
  }) => {
    const id = input?.identity?.providerHandle?.nativeId
    return {
      spec,
      command: spec.command,
      prefixArgs: [],
      args: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: [],
      fullAccess: false,
      resume: id ? { sessionId: id, key: id, mayBeUnsaved: async () => false, lossKeys: [] } : null
    }
  }
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: () => launch(),
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 1_000,
    connect: (input, options) => {
      if (++connects === 2 && cfg?.retry) {
        throw new Error('temporarily offline')
      }
      const next = new AcpScriptedAgent()
      next.on('initialize', (req) =>
        next.reply(req, {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { resume: {} } }
        })
      )
      next.on('session/new', (frame) =>
        next.reply(frame, { sessionId: SESSION, configOptions: CONFIG_OPTIONS })
      )
      next.on('session/resume', (frame) => next.reply(frame, { configOptions: CONFIG_OPTIONS }))
      next.on('session/set_config_option', (frame) =>
        next.reply(frame, { configOptions: CONFIG_OPTIONS })
      )
      agents.push(next)
      return new FakeAcpChild(input, options, next)
    },
    onDispatchSettledLate: (settlement) => getHost()?.settleLateDispatch(settlement),
    onEvent: (event) => getHost()?.handleAdapterEvent(event)
  })
  const registry = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    ...(cfg?.retry ? { recoveryCapsule: true as const } : {}),
    attach: {
      provider: 'antigravity',
      agent: 'antigravity',
      providerHandle: undefined,
      accountHome: { variable: 'GEMINI_HOME', path: join(tmpdir(), 'agent-account') }
    },
    hostDeps: { agents: registry, adapter: router }
  })
  getHost = () => rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agents.forEach((scripted) => scripted.close())
  })
  const request = async (target: AcpScriptedAgent, method: string) => {
    const frames = () => target.frames.filter((frame) => frame.method === method)
    await vi.waitFor(() => expect(frames(), JSON.stringify(target.frames)).toHaveLength(1))
    return frames()[0]!
  }
  return { rig, agents, request, connects: () => connects }
}

it.each([
  ['unknown holder', '?', 'unknown'],
  ['different named holder', 'a', 'managed']
])(
  'starts a restart continuation with the not-moved notice when restore fails with no switch (%s)',
  async (_label, holder, route) => {
    AGY_HOST_SELECTION.note({
      selectedAccountId: 'b',
      accounts: [
        { id: 'a', email: 'a@example.com' },
        { id: 'b', email: 'b@example.com' }
      ]
    })
    const notMoved: AgyChatNotMoved[] = []
    const stopNotMoved = AGY_HOST_SELECTION.onChatNotMoved((notice) => notMoved.push(notice))
    try {
      let restarting = false
      const { rig, agents, request } = await openAntigravityChat(async () => {
        if (!restarting) {
          return { key: 'b', target: 'b' }
        }
        const failed: AgyPreparedLogin = { key: holder, target: 'b', failure: 'restore failed' }
        AGY_HOST_SELECTION.prepared(failed)
        return failed
      })
      await rig.host.close(HOST_TEST_SESSION, 'evict')
      restarting = true
      const params = hostTestSendParams('Continue after restart')
      params.envelope.expectedRuntimeFence =
        rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
      expect(
        await rig.host.send(
          { callerKey: 'trusted-local:restart-continuation' },
          { ...params, continuation: true }
        )
      ).toMatchObject({ ok: true })
      await vi.waitFor(() => expect(agents).toHaveLength(2))
      const prompt = await request(agents[1]!, PROMPT)
      expect(prompt.params).toMatchObject({
        sessionId: SESSION,
        prompt: [{ type: 'text', text: 'Continue after restart' }]
      })
      agents[1]!.reply(prompt, { stopReason: 'end_turn' })
      await eventually(async () => {
        expect(await rig.submission(params.envelope.clientOperationId)).toMatchObject({
          dispatchState: 'accepted'
        })
      })
      expect(rig.store.getRecord(HOST_TEST_SESSION)?.launchedAccount).toMatchObject({
        accountId: holder,
        route
      })
      expect(notMoved).toEqual([
        { sessionId: HOST_TEST_SESSION, to: 'b', reason: 'restore failed' }
      ])
      expect(
        rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)?.child?.accountKey
      ).toBe(holder)
    } finally {
      stopNotMoved()
      AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
    }
  }
)

it.each([
  ['unknown holder', '?'],
  ['admitted holder on disk', 'a']
])(
  'refuses a restart continuation when a real switch happens before a failed restore (%s)',
  async (_label, holder) => {
    const accounts = [
      { id: 'a', email: 'a@example.com' },
      { id: 'b', email: 'b@example.com' }
    ]
    AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts })
    try {
      let restarting = false
      const { rig, agents } = await openAntigravityChat(async () => {
        if (!restarting) {
          return { key: 'a', target: 'a' }
        }
        const target = AGY_HOST_SELECTION.current() ?? ''
        const failed: AgyPreparedLogin = { key: holder, target, failure: 'restore failed' }
        AGY_HOST_SELECTION.prepared(failed)
        return failed
      })
      await rig.host.close(HOST_TEST_SESSION, 'evict')
      restarting = true
      const params = hostTestSendParams('Continue after restart')
      params.envelope.expectedRuntimeFence =
        rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
      expect(
        await rig.host.send(
          { callerKey: 'trusted-local:restart-continuation' },
          {
            ...params,
            continuation: true,
            admitted: () => AGY_HOST_SELECTION.note({ selectedAccountId: 'b', accounts })
          }
        )
      ).toMatchObject({ ok: true })
      await eventually(async () => {
        expect(await rig.submission(params.envelope.clientOperationId)).toMatchObject({
          dispatchState: 'rejected',
          rejection: expect.objectContaining({ kind: 'accountSwitchInProgress' })
        })
      })
      expect(agents).toHaveLength(1)
    } finally {
      AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
    }
  }
)

it('delivers a restart continuation to a kept agent on the on-disk holder with the not-moved notice when restore fails with no switch', async () => {
  const accounts = [
    { id: 'a', email: 'a@example.com' },
    { id: 'b', email: 'b@example.com' }
  ]
  AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts })
  const notMoved: AgyChatNotMoved[] = []
  const stopNotMoved = AGY_HOST_SELECTION.onChatNotMoved((notice) => notMoved.push(notice))
  try {
    let restarting = false
    const { rig, agents, request } = await openAntigravityChat(async () => {
      if (!restarting) {
        return { key: 'a', target: 'a' }
      }
      const failed: AgyPreparedLogin = { key: 'a', target: 'b', failure: 'restore failed' }
      AGY_HOST_SELECTION.prepared(failed)
      return failed
    })
    await rig.host.close(HOST_TEST_SESSION, 'evict')
    AGY_HOST_SELECTION.note({ selectedAccountId: 'b', accounts })
    restarting = true
    const acquire = AcpStructuredSessionAdapter.prototype.acquire
    vi.spyOn(AcpStructuredSessionAdapter.prototype, 'acquire').mockImplementationOnce(
      async function (this: AcpStructuredSessionAdapter, input) {
        const acquired = await acquire.call(this, input)
        return { ...acquired, launchAccount: { kind: 'kept' as const }, accountKey: 'a' }
      }
    )
    const params = hostTestSendParams('Continue after restart')
    params.envelope.expectedRuntimeFence =
      rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    expect(
      await rig.host.send(
        { callerKey: 'trusted-local:restart-continuation' },
        { ...params, continuation: true }
      )
    ).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(agents).toHaveLength(2))
    const prompt = await request(agents[1]!, PROMPT)
    expect(prompt.params).toMatchObject({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Continue after restart' }]
    })
    agents[1]!.reply(prompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await rig.submission(params.envelope.clientOperationId)).toMatchObject({
        dispatchState: 'accepted'
      })
    })
    expect(agents).toHaveLength(2)
    expect(notMoved).toEqual([{ sessionId: HOST_TEST_SESSION, to: 'b', reason: 'restore failed' }])
    expect(
      rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)?.child?.accountKey
    ).toBe('a')
  } finally {
    vi.restoreAllMocks()
    stopNotMoved()
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})

it.each([
  ['different named login', 'c', 'a'],
  ['unknown login with named holder', '?', 'a'],
  ['unknown login with unknown holder', '?', '?']
])(
  'refuses a restart continuation on a kept agent whose login does not match the on-disk holder (%s)',
  async (_label, keptLogin, holder) => {
    const accounts = [
      { id: 'a', email: 'a@example.com' },
      { id: 'b', email: 'b@example.com' },
      { id: 'c', email: 'c@example.com' }
    ]
    AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts })
    try {
      let restarting = false
      const { rig, agents } = await openAntigravityChat(async () => {
        if (!restarting) {
          return { key: 'a', target: 'a' }
        }
        const failed: AgyPreparedLogin = { key: holder, target: 'b', failure: 'restore failed' }
        AGY_HOST_SELECTION.prepared(failed)
        return failed
      })
      await rig.host.close(HOST_TEST_SESSION, 'evict')
      AGY_HOST_SELECTION.note({ selectedAccountId: 'b', accounts })
      restarting = true
      const acquire = AcpStructuredSessionAdapter.prototype.acquire
      vi.spyOn(AcpStructuredSessionAdapter.prototype, 'acquire').mockImplementationOnce(
        async function (this: AcpStructuredSessionAdapter, input) {
          const acquired = await acquire.call(this, input)
          return { ...acquired, launchAccount: { kind: 'kept' as const }, accountKey: keptLogin }
        }
      )
      const params = hostTestSendParams('Continue after restart')
      params.envelope.expectedRuntimeFence =
        rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
      expect(
        await rig.host.send(
          { callerKey: 'trusted-local:restart-continuation' },
          { ...params, continuation: true }
        )
      ).toMatchObject({ ok: true })
      await eventually(async () => {
        expect(await rig.submission(params.envelope.clientOperationId)).toMatchObject({
          dispatchState: 'rejected',
          rejection: expect.objectContaining({ kind: 'accountSwitchInProgress' })
        })
      })
      expect(agents).toHaveLength(2)
      expect(agents[1]!.frames.filter(({ method }) => method === PROMPT)).toHaveLength(0)
    } finally {
      vi.restoreAllMocks()
      AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
    }
  }
)

it('refuses a restart continuation on a kept agent when a real switch happens after admission', async () => {
  const accounts = [
    { id: 'a', email: 'a@example.com' },
    { id: 'b', email: 'b@example.com' }
  ]
  AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts })
  try {
    let restarting = false
    const { rig, agents } = await openAntigravityChat(async () => {
      if (!restarting) {
        return { key: 'a', target: 'a' }
      }
      const failed: AgyPreparedLogin = { key: 'a', target: 'b', failure: 'restore failed' }
      AGY_HOST_SELECTION.prepared(failed)
      return failed
    })
    await rig.host.close(HOST_TEST_SESSION, 'evict')
    AGY_HOST_SELECTION.note({ selectedAccountId: 'b', accounts })
    restarting = true
    const acquire = AcpStructuredSessionAdapter.prototype.acquire
    vi.spyOn(AcpStructuredSessionAdapter.prototype, 'acquire').mockImplementationOnce(
      async function (this: AcpStructuredSessionAdapter, input) {
        const acquired = await acquire.call(this, input)
        AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts })
        return { ...acquired, launchAccount: { kind: 'kept' as const }, accountKey: 'a' }
      }
    )
    const params = hostTestSendParams('Continue after restart')
    params.envelope.expectedRuntimeFence =
      rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    expect(
      await rig.host.send(
        { callerKey: 'trusted-local:restart-continuation' },
        { ...params, continuation: true }
      )
    ).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await rig.submission(params.envelope.clientOperationId)).toMatchObject({
        dispatchState: 'rejected',
        rejection: expect.objectContaining({ kind: 'accountSwitchInProgress' })
      })
    })
    expect(agents).toHaveLength(2)
    expect(agents[1]!.frames.filter(({ method }) => method === PROMPT)).toHaveLength(0)
  } finally {
    vi.restoreAllMocks()
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})

async function setupRetryingAntigravityRestart(cfg?: {
  prepare?: () => Promise<AgyPreparedLogin>
  beforeSpawn?: (n: number) => void
}) {
  const chat = await openAntigravityChat(cfg?.prepare ?? (async () => ({ key: '', target: '' })), {
    retry: true,
    beforeSpawn: cfg?.beforeSpawn
  })
  expect(await chat.rig.send('finish the task').result).toMatchObject({ ok: true })
  await chat.request(chat.agents[0]!, PROMPT)
  await chat.rig.quitRestartHostProcess()
  expect(await chat.rig.restartOffers()).toHaveLength(1)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await chat.rig.host.restartResume.continueAfterRestart(undefined, 'launch', undefined, {
    automatic: true
  })
  const done = chat.rig.host.restartResume.startRetryResult(HOST_TEST_SESSION)!
  expect([Boolean(done), chat.connects(), chat.agents.length]).toEqual([true, 2, 1])
  const selection = () =>
    chat.rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)?.restartSelection
  return { ...chat, done, selection }
}

it.each([
  ['a direct agy login', noteAgyDirectLoginChanged],
  ['the Antigravity auth method', emitAntigravityChatAuthChanged]
])('cancels the next automatic retry wave when %s changes during backoff', async (_label, emit) => {
  const { agents, connects, done, selection } = await setupRetryingAntigravityRestart()
  emit()
  await vi.advanceTimersByTimeAsync(60_000)
  expect([await done, connects(), agents.length, selection()]).toEqual([false, 2, 1, undefined])
})

it('retries and delivers the next automatic wave when the Antigravity account is unchanged', async () => {
  const { agents, request, connects, done, selection } = await setupRetryingAntigravityRestart()
  await vi.advanceTimersByTimeAsync(60_000)
  await vi.waitFor(() => expect(agents).toHaveLength(2))
  const prompt = await request(agents[1]!, PROMPT)
  expect(prompt.params).toMatchObject({ sessionId: SESSION })
  agents[1]!.reply(prompt, { stopReason: 'end_turn' })
  expect([await done, connects(), selection()]).toEqual([true, 3, undefined])
})

it('refuses an automatic retry wave without spawning when the saved Antigravity selection switches after admission', async () => {
  const accounts = ['a', 'b'].map((id) => ({ id, email: `${id}@example.com` }))
  AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts })
  let prepares = 0
  const { rig, agents, connects, done, selection } = await setupRetryingAntigravityRestart({
    prepare: async () => {
      prepares += 1
      const s = AGY_HOST_SELECTION.current() ?? ''
      return { key: s, target: s }
    },
    beforeSpawn: (n) => {
      if (n === 3) {
        AGY_HOST_SELECTION.note({ selectedAccountId: 'b', accounts })
      }
    }
  })
  await vi.advanceTimersByTimeAsync(60_000)
  const got = [await done, prepares, connects(), agents.length, selection()]
  expect(got).toEqual([false, 3, 2, 1, undefined])
  expect(await rig.host.restartResume.listFailures()).toEqual([
    expect.objectContaining({ sessionId: HOST_TEST_SESSION, retryable: true })
  ])
})
