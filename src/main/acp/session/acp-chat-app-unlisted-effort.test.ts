import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  eventually,
  type RigSendOptions
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import {
  AcpScriptedAgent,
  type FakeFrame
} from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

// Kiro and DSH refuse a saved effort the picked model lacks; a chat app's message leaves it out.

const CHAT_APP: RigSendOptions = { internal: true, personsMessage: true, origin: 'connector' }
const ACCOUNT_HOMES = { kiro: 'KIRO_HOME', dsh: 'DSH_HOME', omp: 'PI_CODING_AGENT_DIR' }
/** `unlisted` runs, but is in no list and reports no effort menu. */
const EFFORTS: Record<string, string[]> = {
  deep: ['low', 'high'],
  wide: ['low', 'high', 'max'],
  quick: ['low']
}

const disposals: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

function params(frame: FakeFrame): Record<string, unknown> {
  return typeof frame.params === 'object' && frame.params !== null ? { ...frame.params } : {}
}

/** A chat saved on `deep` with effort high. */
async function openChat(name: keyof typeof ACCOUNT_HOMES) {
  const spec = acpLaunchSpecFor(name)!
  const agent = new AcpScriptedAgent()
  let model = 'deep'
  let effort = 'low'
  const select = (id: string, category: string, currentValue: string, values: string[]) => ({
    id,
    name: id,
    category,
    type: 'select',
    currentValue,
    options: values.map((value) => ({ value, name: value }))
  })
  const configOptions = () => [
    select('model', 'model', model, Object.keys(EFFORTS)),
    ...(EFFORTS[model] ? [select('effort', 'thought_level', effort, EFFORTS[model])] : [])
  ]
  agent.on('initialize', (frame) =>
    agent.reply(frame, {
      protocolVersion: 1,
      agentInfo: { name, title: name, version: '99.0.0' },
      agentCapabilities: {}
    })
  )
  agent.on('session/new', (frame) =>
    agent.reply(frame, { sessionId: 'native-session', configOptions: configOptions() })
  )
  agent.on('session/set_config_option', (frame) => {
    const { configId, value } = params(frame)
    if (configId === 'model') {
      model = String(value)
      effort = EFFORTS[model]?.[0] ?? ''
    } else {
      effort = String(value)
    }
    agent.reply(frame, { configOptions: configOptions() })
  })
  /** What each prompt ran on, by its text. */
  const ran: { text: string; model: string; effort: string; frame: FakeFrame }[] = []
  agent.on('session/prompt', (frame) =>
    ran.push({ text: JSON.stringify(params(frame).prompt), model, effort, frame })
  )
  const launch = async () => ({
    spec,
    command: spec.command,
    prefixArgs: [],
    args: [],
    cwd: tmpdir(),
    env: {},
    envToDelete: [],
    fullAccess: false,
    resume: null
  })
  let host: StructuredAgentSessionHost | undefined
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: launch,
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 1_000,
    connect: (input, options) => new FakeAcpChild(input, options, agent),
    onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: name,
      agent: name,
      providerHandle: undefined,
      accountHome: { variable: ACCOUNT_HOMES[name], path: join(tmpdir(), 'agent-account') }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agent.close()
  })
  const record = () => rig.store.getRecord(HOST_TEST_SESSION)!
  const fence = () => record().lease.runtimeFence
  await rig.store.replaceSessionOptions({
    sessionId: HOST_TEST_SESSION,
    fence: fence(),
    options: { model: 'deep', effort: 'high' },
    now: HOST_TEST_NOW
  })
  return {
    saved: () => record().options,
    submission: rig.submission,
    send: (text: string, options?: RigSendOptions, delivery?: 'queue-if-active') =>
      rig.send(text, delivery, { ...options, fence: fence() }),
    /** The composer's model picker: only the model, never the effort. */
    pickModel: async (value: string) => {
      const fields = { key: 'model', value }
      const picked = await rig.host.setOption(QUEUED_RIG_CALLER, {
        envelope: {
          ...rig.envelope(fields, 'agentSession.setOption', hostTestOperationId()),
          expectedRuntimeFence: fence()
        },
        ...fields
      })
      expect(picked).toMatchObject({ ok: true })
    },
    ranOn: async (text: string) => {
      await eventually(() => expect(ran.some((run) => run.text.includes(text))).toBe(true))
      const run = ran.find((entry) => entry.text.includes(text))!
      return { model: run.model, effort: run.effort }
    },
    finish: (text: string) =>
      agent.reply(ran.find((run) => run.text.includes(text))!.frame, { stopReason: 'end_turn' })
  }
}

it.each(['kiro', 'dsh'] as const)(
  '%s runs an arriving chat app message without the effort its model lacks, and has it back on the old model',
  async (name) => {
    const chat = await openChat(name)
    await chat.pickModel('quick')
    await chat.send('ARRIVES', CHAT_APP).result
    expect(await chat.ranOn('ARRIVES')).toEqual({ model: 'quick', effort: 'low' })
    expect(chat.saved()).toMatchObject({ model: 'quick', effort: 'high' })
    chat.finish('ARRIVES')
    await chat.pickModel('deep')
    await chat.send('BACK', CHAT_APP).result
    expect(await chat.ranOn('BACK')).toEqual({ model: 'deep', effort: 'high' })
  }
)

it('runs a waiting chat app message without the effort the model picked meanwhile lacks', async () => {
  const chat = await openChat('dsh')
  await chat.send('FIRST', CHAT_APP).result
  expect(await chat.ranOn('FIRST')).toEqual({ model: 'deep', effort: 'high' })
  expect(await chat.send('WAITED', CHAT_APP, 'queue-if-active').result).toMatchObject({
    ok: true,
    value: { queued: { state: 'waiting' } }
  })
  await chat.pickModel('quick')
  chat.finish('FIRST')
  expect(await chat.ranOn('WAITED')).toEqual({ model: 'quick', effort: 'low' })
})

it('keeps the saved effort for a chat app message when the picked model has it', async () => {
  const chat = await openChat('dsh')
  await chat.pickModel('wide')
  await chat.send('ARRIVES', CHAT_APP).result
  expect(await chat.ranOn('ARRIVES')).toEqual({ model: 'wide', effort: 'high' })
})

it('sends a chat app message on a model Orca does not know', async () => {
  const chat = await openChat('dsh')
  await chat.pickModel('unlisted')
  await chat.send('ARRIVES', CHAT_APP).result
  expect(await chat.ranOn('ARRIVES')).toEqual({ model: 'unlisted', effort: '' })
})

it('still refuses a message typed in Orca', async () => {
  const chat = await openChat('dsh')
  await chat.pickModel('quick')
  const typed = chat.send('TYPED')
  await typed.result
  await eventually(async () =>
    expect(await chat.submission(typed.id)).toMatchObject({
      dispatchState: 'rejected',
      reason: expect.stringContaining('the selected model has no high reasoning effort')
    })
  )
})

it('still hands OMP the saved effort, which OMP fits to the model itself', async () => {
  const chat = await openChat('omp')
  await chat.pickModel('quick')
  await chat.send('ARRIVES', CHAT_APP).result
  expect(await chat.ranOn('ARRIVES')).toEqual({ model: 'quick', effort: 'high' })
})
