import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import {
  OPENCODE_ACP_DIALECT,
  OPENCODE_REACTIVE_ACP_DIALECT
} from '../acp-dialects/opencode-dialect'
import { DSH_ACP_DIALECT } from '../acp-dialects/dsh-dialect'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { AcpStructuredPrompts } from '../requests/acp-structured-prompts'
import { AcpAgentError } from '../transport/acp-errors'
import { prepareAcpMessageOptions } from '../turns/acp-message-execution-options'
import { AcpStructuredTurns } from '../turns/acp-structured-turns'
import * as telemetryClient from '../../telemetry/client'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'
import type { AcpStructuredSession } from './acp-structured-session-contract'

const SESSION = 'ses_opencode_steering'
const PROMPT = 'session/prompt'
const CANCEL = 'session/cancel'
const STEER = '_session/steering'
const SET_OPTION = 'session/set_config_option'
let cleanup = async () => {}

const modelConfig = (models: readonly string[], current = models[0]!): SessionConfigOption[] => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: current,
    options: models.map((value) => ({ value, name: value }))
  }
]

const notifyModels = (agent: AcpScriptedAgent, models: readonly string[], current?: string) =>
  agent.notify('session/update', {
    sessionId: SESSION,
    update: {
      sessionUpdate: 'config_option_update',
      configOptions: modelConfig(models, current)
    }
  })

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  await cleanup()
  cleanup = async () => {}
})

async function openOpenCodeChat(configOptions?: unknown[]) {
  const spec = acpLaunchSpecFor('opencode')!
  const agent = new AcpScriptedAgent()
  let host: StructuredAgentSessionHost | undefined
  agent.on('initialize', (request) =>
    agent.reply(request, {
      protocolVersion: 1,
      agentCapabilities: {},
      _meta: { steering: { supported: true } }
    })
  )
  agent.on('session/new', (request) =>
    agent.reply(request, { sessionId: SESSION, ...(configOptions ? { configOptions } : {}) })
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
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: launch,
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 1,
    connect: (input, options) => new FakeAcpChild(input, options, agent),
    onDispatchSettledLate: (settlement) => host?.mutations.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'opencode',
      agent: 'opencode',
      providerHandle: undefined,
      accountHome: { kind: 'opencode', locator: { kind: 'unmanaged' } }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  cleanup = async () => {
    await router.closeAll()
    await rig.dispose()
    agent.close()
  }
  const exchanged = () =>
    agent.frames.filter(({ method }) => [PROMPT, CANCEL, STEER].includes(method ?? ''))
  const optionWrites = () => agent.frames.filter(({ method }) => method === SET_OPTION)
  const frame = async (index: number) => {
    await vi.waitFor(() => expect(exchanged()).toHaveLength(index + 1))
    return exchanged()[index]!
  }
  return { rig, agent, adapter, exchanged, optionWrites, frame }
}

it.each(['promptRequired', 'failed', 'rpc-error'])(
  'holds a steer refused with %s for the next prompt without cancelling the turn',
  async (refusal) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { rig, agent, exchanged, frame } = await openOpenCodeChat()
    expect(await rig.send('Keep working.').result).toMatchObject({ ok: true })
    const first = await frame(0)
    expect(await rig.send('Also check this.').result).toMatchObject({ ok: true })
    const steer = await frame(1)
    if (refusal === 'rpc-error') {
      agent.fail(steer, -32602, 'Invalid params')
    } else {
      agent.reply(steer, { outcome: refusal })
    }
    await vi.advanceTimersByTimeAsync(60_000)
    expect(exchanged().map(({ method }) => method)).toEqual([PROMPT, STEER])

    agent.reply(first, { stopReason: 'end_turn' })
    const next = await frame(2)
    expect(next).toMatchObject({
      method: PROMPT,
      params: { prompt: [{ type: 'text', text: 'Also check this.' }] }
    })
    agent.reply(next, { stopReason: 'end_turn' })
  }
)

it('holds a slash command for the next prompt while plain text joins the running turn', async () => {
  const { rig, agent, adapter, exchanged, frame } = await openOpenCodeChat()
  const send = async (text: string) =>
    expect(await rig.send(text).result).toMatchObject({ ok: true })
  const words = (text: string) => ({ sessionId: SESSION, prompt: [{ type: 'text', text }] })

  await send('Keep working.')
  const first = await frame(0)
  agent.notify('session/update', {
    sessionId: SESSION,
    update: {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'review', description: 'Review changes' }]
    }
  })
  await vi.waitFor(() =>
    expect(adapter.readCommands(HOST_TEST_SESSION)).toMatchObject([{ name: 'review' }])
  )

  await send('/unlisted stays plain text')
  const steer = await frame(1)
  expect(steer).toMatchObject({ method: STEER, params: words('/unlisted stays plain text') })
  agent.reply(steer, { outcome: 'injected' })
  await vi.waitFor(() => expect(adapter.steeringMode?.(HOST_TEST_SESSION)).toBe('inject'))

  await send('/review src')
  await vi.waitFor(() => expect(adapter.steeringMode?.(HOST_TEST_SESSION)).toBe('queue'))
  expect(exchanged()).toHaveLength(2)

  agent.reply(first, { stopReason: 'end_turn' })
  const next = await frame(2)
  expect(next).toMatchObject({ method: PROMPT, params: words('/review src') })
  agent.reply(next, { stopReason: 'end_turn' })
})

it.each(['after refusal', 'before refusal'] as const)(
  'retries a refused OpenCode model once listed %s and sends the prompt once',
  async (order) => {
    const { rig, agent, optionWrites, exchanged, frame } = await openOpenCodeChat(
      modelConfig(['anthropic/claude-sonnet-4-5'])
    )
    let calls = 0
    agent.on(SET_OPTION, (request) => {
      calls += 1
      if (calls === 1) {
        if (order === 'before refusal') {
          notifyModels(agent, ['anthropic/claude-sonnet-4-5', 'fake/m'])
        }
        agent.fail(request, -32602, 'Invalid params: model not found: fake/m', {
          modelId: 'fake/m'
        })
        if (order === 'after refusal') {
          setImmediate(() => notifyModels(agent, ['anthropic/claude-sonnet-4-5', 'fake/m']))
        }
        return
      }
      agent.reply(request, {
        configOptions: modelConfig(['anthropic/claude-sonnet-4-5', 'fake/m'], 'fake/m')
      })
    })

    expect(
      await rig.send('Run on fake.', undefined, { carried: { model: 'fake/m' } }).result
    ).toMatchObject({ ok: true })
    const prompt = await frame(0)
    expect(optionWrites()).toHaveLength(2)
    expect(optionWrites().map(({ params }) => params)).toEqual([
      { sessionId: SESSION, configId: 'model', value: 'fake/m' },
      { sessionId: SESSION, configId: 'model', value: 'fake/m' }
    ])
    expect(exchanged()).toHaveLength(1)
    expect(prompt).toMatchObject({
      method: PROMPT,
      params: { sessionId: SESSION, prompt: [{ type: 'text', text: 'Run on fake.' }] }
    })
    agent.reply(prompt, { stopReason: 'end_turn' })
  }
)

it('cancels the late-model wait on Stop and ignores a later model list', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { rig, agent, optionWrites, exchanged } = await openOpenCodeChat(
    modelConfig(['anthropic/claude-sonnet-4-5'])
  )
  agent.on(SET_OPTION, (request) =>
    agent.fail(request, -32602, 'Invalid params: model not found: fake/m', { modelId: 'fake/m' })
  )

  const sent = rig.send('Stop me.', undefined, { carried: { model: 'fake/m' } })
  expect(await sent.result).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(optionWrites()).toHaveLength(1))
  await vi.advanceTimersByTimeAsync(500)
  expect((await rig.submission(sent.id))?.dispatchState).toBe('pending')

  expect(await rig.stop()).toMatchObject({ ok: true })
  notifyModels(agent, ['anthropic/claude-sonnet-4-5', 'fake/m'])
  await vi.advanceTimersByTimeAsync(3_500)
  await vi.waitFor(async () =>
    expect((await rig.submission(sent.id))?.dispatchState).toBe('rejected')
  )
  expect((await rig.submission(sent.id))?.rejection?.kind).toBe('cancelled')
  expect(optionWrites()).toHaveLength(1)
  expect(exchanged()).toHaveLength(0)
})

it('surfaces the original refusal after waiting up to 3s when the model never appears', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { rig, agent, optionWrites, exchanged } = await openOpenCodeChat(
    modelConfig(['anthropic/claude-sonnet-4-5'])
  )
  agent.on(SET_OPTION, (request) =>
    agent.fail(request, -32602, 'Invalid params: model not found: fake/missing', {
      modelId: 'fake/missing'
    })
  )

  const sent = rig.send('Missing model.', undefined, { carried: { model: 'fake/missing' } })
  expect(await sent.result).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(optionWrites()).toHaveLength(1))
  await vi.advanceTimersByTimeAsync(2_500)
  expect((await rig.submission(sent.id))?.dispatchState).toBe('pending')

  await vi.advanceTimersByTimeAsync(600)
  await vi.waitFor(async () =>
    expect((await rig.submission(sent.id))?.dispatchState).toBe('rejected')
  )
  expect(await rig.submission(sent.id)).toMatchObject({
    dispatchState: 'rejected',
    rejection: { kind: 'modelUnavailable' }
  })
  expect(optionWrites()).toHaveLength(1)
  expect(exchanged()).toHaveLength(0)
})

it('sends an unlisted model without waiting when OpenCode accepts it at once', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { rig, agent, optionWrites, exchanged, frame } = await openOpenCodeChat(
    modelConfig(['anthropic/claude-sonnet-4-5'])
  )
  agent.on(SET_OPTION, (request) =>
    agent.reply(request, {
      configOptions: modelConfig(['anthropic/claude-sonnet-4-5'], 'custom/gateway')
    })
  )

  expect(
    await rig.send('Custom gateway.', undefined, { carried: { model: 'custom/gateway' } }).result
  ).toMatchObject({ ok: true })
  const prompt = await frame(0)
  expect(optionWrites()).toHaveLength(1)
  expect(optionWrites()[0]?.params).toEqual({
    sessionId: SESSION,
    configId: 'model',
    value: 'custom/gateway'
  })
  expect(exchanged()).toHaveLength(1)
  agent.reply(prompt, { stopReason: 'end_turn' })
})

it('ends the late-model wait immediately when the child closes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { rig, agent, optionWrites, exchanged } = await openOpenCodeChat(
    modelConfig(['anthropic/claude-sonnet-4-5'])
  )
  agent.on(SET_OPTION, (request) =>
    agent.fail(request, -32602, 'Invalid params: model not found: fake/m', { modelId: 'fake/m' })
  )

  const sent = rig.send('Child dies.', undefined, { carried: { model: 'fake/m' } })
  expect(await sent.result).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(optionWrites()).toHaveLength(1))
  await vi.advanceTimersByTimeAsync(500)
  expect((await rig.submission(sent.id))?.dispatchState).toBe('pending')

  agent.close()
  await vi.waitFor(async () =>
    expect((await rig.submission(sent.id))?.dispatchState).toBe('rejected')
  )
  expect(optionWrites()).toHaveLength(1)
  expect(exchanged()).toHaveLength(0)
})

it('skips wait, retry and telemetry once 3s have passed since open, even when listed', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const trackSpy = vi.spyOn(telemetryClient, 'track')
  const { rig, agent, optionWrites, exchanged } = await openOpenCodeChat(
    modelConfig(['anthropic/claude-sonnet-4-5', 'fake/m'])
  )
  agent.on(SET_OPTION, (request) =>
    agent.fail(request, -32602, 'Invalid params', { modelId: 'fake/m' })
  )

  await vi.advanceTimersByTimeAsync(10_000)
  const sent = rig.send('Late send.', undefined, { carried: { model: 'fake/m' } })
  expect(await sent.result).toMatchObject({ ok: true })
  await vi.waitFor(async () =>
    expect((await rig.submission(sent.id))?.dispatchState).toBe('rejected')
  )
  expect(await rig.submission(sent.id)).toMatchObject({
    dispatchState: 'rejected',
    rejection: { kind: 'modelUnavailable' }
  })
  expect(optionWrites()).toHaveLength(1)
  expect(exchanged()).toHaveLength(0)
  expect(trackSpy).not.toHaveBeenCalledWith('native_chat_late_model_outcome', expect.anything())
})

it('does not retry when a late update wakes a delayed timer past the 3s deadline', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let now = 1_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const { rig, agent, optionWrites, exchanged } = await openOpenCodeChat(
    modelConfig(['anthropic/claude-sonnet-4-5'])
  )
  agent.on(SET_OPTION, (request) =>
    agent.fail(request, -32602, 'Invalid params', { modelId: 'fake/m' })
  )

  const sent = rig.send('Delayed timer.', undefined, { carried: { model: 'fake/m' } })
  expect(await sent.result).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(optionWrites()).toHaveLength(1))

  now = 4_500
  notifyModels(agent, ['anthropic/claude-sonnet-4-5', 'fake/m'])
  await vi.waitFor(async () =>
    expect((await rig.submission(sent.id))?.dispatchState).toBe('rejected')
  )
  expect(await rig.submission(sent.id)).toMatchObject({
    dispatchState: 'rejected',
    rejection: { kind: 'modelUnavailable' }
  })
  expect(optionWrites()).toHaveLength(1)
  expect(exchanged()).toHaveLength(0)
})

it('matches the wire slash id for a #variant model and ignores a different variant', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { rig, agent, optionWrites, exchanged, frame } = await openOpenCodeChat(
    modelConfig(['anthropic/claude-sonnet-4-5'])
  )
  let calls = 0
  agent.on(SET_OPTION, (request) => {
    calls += 1
    if (calls === 1) {
      agent.fail(request, -32602, 'Invalid params', { modelId: 'fake/m/high' })
      return
    }
    agent.reply(request, {
      configOptions: modelConfig(['anthropic/claude-sonnet-4-5', 'fake/m/high'], 'fake/m/high')
    })
  })

  const sent = rig.send('High variant.', undefined, { carried: { model: 'fake/m#high' } })
  expect(await sent.result).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(optionWrites()).toHaveLength(1))

  notifyModels(agent, ['anthropic/claude-sonnet-4-5', 'fake/m/low'])
  await vi.advanceTimersByTimeAsync(500)
  expect(optionWrites()).toHaveLength(1)
  expect((await rig.submission(sent.id))?.dispatchState).toBe('pending')

  notifyModels(agent, ['anthropic/claude-sonnet-4-5', 'fake/m/high'])
  const prompt = await frame(0)
  expect(optionWrites().map(({ params }) => params)).toEqual([
    { sessionId: SESSION, configId: 'model', value: 'fake/m/high' },
    { sessionId: SESSION, configId: 'model', value: 'fake/m/high' }
  ])
  expect(exchanged()).toHaveLength(1)
  agent.reply(prompt, { stopReason: 'end_turn' })
})

it('uses the structured unknownModelOption matcher on reactive OpenCode only', async () => {
  expect(OPENCODE_REACTIVE_ACP_DIALECT.waitsForLateModel).toBe(true)
  expect(OPENCODE_ACP_DIALECT.waitsForLateModel).toBeUndefined()
  expect(DSH_ACP_DIALECT.waitsForLateModel).toBeUndefined()

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const { rig, agent, optionWrites, exchanged } = await openOpenCodeChat(
    modelConfig(['anthropic/claude-sonnet-4-5'])
  )
  agent.on(SET_OPTION, (request) =>
    agent.fail(request, -32602, 'Invalid params: model not found: fake/m')
  )

  const sent = rig.send('Text only lookalike.', undefined, { carried: { model: 'fake/m' } })
  expect(await sent.result).toMatchObject({ ok: true })
  await vi.waitFor(async () =>
    expect((await rig.submission(sent.id))?.dispatchState).toBe('rejected')
  )
  expect(optionWrites()).toHaveLength(1)
  expect(exchanged()).toHaveLength(0)
})

it('preserves a real second error while a second unknownModelOption ends as modelUnavailable', async () => {
  const { rig, agent, optionWrites, exchanged } = await openOpenCodeChat(
    modelConfig(['anthropic/claude-sonnet-4-5'])
  )
  let calls = 0
  agent.on(SET_OPTION, (request) => {
    calls += 1
    if (calls === 1) {
      agent.fail(request, -32602, 'Invalid params', { modelId: 'fake/m' })
      setImmediate(() => notifyModels(agent, ['anthropic/claude-sonnet-4-5', 'fake/m']))
      return
    }
    agent.fail(request, -32000, 'Authentication required')
  })

  const sent = rig.send('Auth on retry.', undefined, { carried: { model: 'fake/m' } })
  expect(await sent.result).toMatchObject({ ok: true })
  await vi.waitFor(async () =>
    expect((await rig.submission(sent.id))?.dispatchState).toBe('rejected')
  )
  expect(await rig.submission(sent.id)).toMatchObject({
    dispatchState: 'rejected',
    rejection: { kind: 'notSignedIn' }
  })
  expect(optionWrites()).toHaveLength(2)
  expect(exchanged()).toHaveLength(0)
})

function openCodeSessionFixture(options: AcpStructuredOptions): AcpStructuredSession {
  const spec = acpLaunchSpecFor('opencode')
  if (!spec) {
    throw new Error('Missing OpenCode ACP launch spec')
  }
  const agent = new AcpScriptedAgent()
  const connection = new FakeAcpChild(
    { command: spec.command, args: [], cwd: tmpdir(), env: {} },
    {},
    agent
  )
  const lane = new AcpStructuredLane({
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    sessionId: 'chat',
    providerSessionId: SESSION,
    agent: spec.agent,
    agentName: 'OpenCode',
    generation: 'generation',
    dialect: spec.dialect,
    logger: { warn: () => {}, error: () => {} },
    onInputAccepted: () => {},
    onFailed: () => {}
  })
  const prompts = new AcpStructuredPrompts(
    () => lane,
    () => false
  )
  const turns = new AcpStructuredTurns({
    connection,
    lane,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    agentName: 'OpenCode',
    now: () => 0,
    settle: () => {},
    sessionLost: () => {}
  })
  cleanup = async () => {
    lane.dispose()
    await connection.close()
    agent.close()
  }
  return {
    sessionId: 'chat',
    fence: 1,
    acquisitionGeneration: 'generation',
    spec,
    cwd: tmpdir(),
    permissionModes: undefined,
    permission: 'own',
    launchArgsGrantFullAccess: false,
    connection,
    lane,
    prompts,
    options,
    turns,
    closeRequested: false,
    failureClose: null,
    journalClosed: null,
    ended: false,
    exitObservedAt: null,
    dispose: () => {},
    open: async () => ({ reportedOptions: {} })
  }
}

it.each(['stopped', 'lost'] as const)(
  'records ended instead of recovered when the retry succeeds after %s',
  async (why) => {
    vi.spyOn(telemetryClient, 'isTelemetryEnabled').mockReturnValue(true)
    vi.spyOn(telemetryClient, 'telemetrySettings').mockReturnValue({
      installId: '0000',
      optedIn: true,
      existedBeforeTelemetryRelease: false
    })
    const trackSpy = vi.spyOn(telemetryClient, 'track').mockReturnValue(true)
    const options = new AcpStructuredOptions(OPENCODE_REACTIVE_ACP_DIALECT)
    options.adoptSession({ configOptions: modelConfig(['anthropic/claude-sonnet-4-5']) }, 'new')
    const controller = new AbortController()
    let current = true
    let calls = 0
    const setOption = async () => {
      calls += 1
      if (calls === 1) {
        options.adoptConfigOptions(modelConfig(['anthropic/claude-sonnet-4-5', 'fake/m']))
        throw new AcpAgentError(-32602, 'Invalid params', { modelId: 'fake/m' })
      }
      if (why === 'stopped') {
        options.adoptOwnWrite('model', 'fake/m')
        controller.abort(new Error('stopped'))
      } else {
        current = false
      }
    }
    const session = openCodeSessionFixture(options)
    expect(
      await prepareAcpMessageOptions(
        session,
        { model: 'fake/m' },
        setOption,
        () => current,
        controller.signal
      )
    ).toEqual(why === 'stopped' ? { applied: true, confirmedModel: 'fake/m' } : { applied: false })
    expect(calls).toBe(2)
    expect(trackSpy).toHaveBeenCalledWith('native_chat_late_model_outcome', {
      agent_kind: 'opencode',
      result: 'ended',
      sample_rate: 0.125
    })
  }
)
