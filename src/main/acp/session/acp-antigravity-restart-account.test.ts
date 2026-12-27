import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  AGY_HOST_SELECTION,
  type AgyPreparedLogin
} from '../../antigravity/accounts/agy-account-selection'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestSendParams
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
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

async function openAntigravityChat(prepare: () => Promise<AgyPreparedLogin>) {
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
    onDispatchSettledLate: (settlement) => host?.mutations.settleLateDispatch(settlement),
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
