import * as gate from '../../../shared/shell/launch/agents/agy-shell-function'
import { acpLaunchSpecForAccount } from '../launch/acp-launch-command'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  AGY_HOST_SELECTION,
  type AgyChatNotMoved,
  type AgyPreparedLogin
} from '../../antigravity/agy-account-selection'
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
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

async function openAntigravityChat(
  prepare: () => Promise<AgyPreparedLogin>,
  resolveSpec?: () => AcpLaunchSpec
) {
  const spec = {
    ...acpLaunchSpecFor('antigravity')!,
    resumePreference: 'resume' as const,
    account: { ...acpLaunchSpecFor('antigravity')!.account, prepare }
  }
  const agents: AcpScriptedAgent[] = []
  let host: StructuredAgentSessionHost | undefined
  const launch = async (input?: {
    identity?: { providerHandle?: { nativeId: string } | null }
  }) => {
    const id = input?.identity?.providerHandle?.nativeId
    return {
      spec: resolveSpec?.() ?? spec,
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
    onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const registry = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'antigravity',
      agent: 'antigravity',
      providerHandle: undefined,
      accountHome: { variable: 'GEMINI_HOME', path: join(tmpdir(), 'agent-account') }
    },
    hostDeps: { agents: registry, adapter: router }
  })
  host = rig.host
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
  return { rig, agents, request }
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

it.each([
  ['', 'a'],
  ['a', 'b'],
  ['a', '']
])('hands over only to the last pick when %s changes to %s during startup', async (from, to) => {
  const flag = vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  const select = (id: string) =>
    AGY_HOST_SELECTION.note({
      selectedAccountId: id || null,
      accounts: ['a', 'b'].map((id) => ({ id, email: null }))
    })
  select(from)
  try {
    const resolve = () => {
      const id = AGY_HOST_SELECTION.current()
      const path = id ? join(tmpdir(), 'antigravity-profiles', id) : join(tmpdir(), '.gemini')
      const bound = acpLaunchSpecForAccount(acpLaunchSpecFor('antigravity')!, {
        variable: 'GEMINI_HOME',
        path
      })
      select(to)
      return id
        ? { ...bound, account: { ...bound.account, prepare: async () => undefined } }
        : bound
    }
    const { rig, agents, request } = await openAntigravityChat(
      async () => ({ key: from, target: from }),
      resolve
    )
    const { result } = rig.send('follow the pick')
    expect(await result).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(agents).toHaveLength(2))
    const prompt = await request(agents[1]!, PROMPT)
    expect(agents[0]!.frames.some((frame) => frame.method === PROMPT)).toBe(false)
    expect(
      rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)?.child?.accountKey
    ).toBe(to)
    agents[1]!.reply(prompt, { stopReason: 'end_turn' })
  } finally {
    flag.mockRestore()
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})
