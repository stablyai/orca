import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { GOOSE_LAUNCH_SPEC } from '../../goose/goose-acp-launch-spec'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_SESSION,
  hostTestOperationId,
  hostTestMessage
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { GOOSE_ACP_DIALECT } from '../acp-dialects/goose-dialect'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { acpStructuredAgentDefinition } from '../session/acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from '../session/acp-structured-session-adapter'
import { applyAcpSessionOption } from './acp-session-option-write'
import { AcpStructuredOptions } from './acp-structured-options'

function config(
  provider: string,
  model: string,
  models = [model],
  effort = 'low'
): SessionConfigOption[] {
  return [
    {
      id: 'provider',
      name: 'Provider',
      type: 'select',
      currentValue: provider,
      options: [
        { value: 'anthropic', name: 'Anthropic' },
        { value: 'google', name: 'Google' }
      ]
    },
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: model,
      options: models.map((value) => ({ value, name: value }))
    },
    {
      id: 'thinking',
      name: 'Thinking',
      category: 'thought_level',
      type: 'select',
      currentValue: effort,
      options: [{ value: effort, name: effort }]
    }
  ]
}

it('discards a provider response that arrives after the write was withdrawn', async () => {
  const started = Promise.withResolvers<void>()
  const late = Promise.withResolvers<{ configOptions: SessionConfigOption[] }>()
  const options = new AcpStructuredOptions(GOOSE_ACP_DIALECT)
  options.adoptSession({ configOptions: config('anthropic', 'sonnet') })
  options.adoptOwnWrite('model', 'sonnet')
  options.adoptOwnWrite('effort', 'low')
  const operation = new AbortController()
  const pending = applyAcpSessionOption(
    {
      spec: { agent: 'goose' },
      options,
      connection: {
        setConfigOption: () => {
          started.resolve()
          return late.promise
        },
        setModel: async () => {
          throw new Error('unexpected legacy model write')
        }
      }
    },
    { key: 'modelProvider', value: 'google' },
    { agent: 'goose', timeoutMs: 2_000, signal: operation.signal }
  )
  await Promise.race([started.promise, pending])
  operation.abort(new Error('session changed'))
  await expect(pending).rejects.toThrow('session changed')
  late.resolve({ configOptions: config('google', 'flash') })
  await options.whenControlsSettle()
  expect(options.read().modelProvider?.current).toBe('anthropic')
  expect(options.read().current.model).toBe('sonnet')
  expect(options.appliedInput.has('model')).toBe(false)
  expect(options.appliedInput.has('effort')).toBe(false)
})

it('preserves the legacy current model without exposing other legacy models as provider choices', () => {
  const options = new AcpStructuredOptions(GOOSE_ACP_DIALECT)
  options.adoptSession({
    configOptions: config('anthropic', 'sonnet').filter(({ id }) => id !== 'model'),
    models: {
      currentModelId: 'sonnet',
      availableModels: [
        { modelId: 'sonnet', name: 'Sonnet' },
        { modelId: 'flash', name: 'Flash' }
      ]
    }
  })
  expect(options.read().current.model).toBe('sonnet')
  expect(options.read().models.map(({ id }) => id)).toEqual(['sonnet'])
})

it('keeps provider-scoped models out of the account catalog on start and reattach', () => {
  const scoped = new AcpStructuredOptions(GOOSE_ACP_DIALECT)
  scoped.adoptSession({ configOptions: config('google', 'flash') })
  expect(scoped.modelListing.start(false)).toBeUndefined()
  expect(scoped.modelListing.start(true)).toBeUndefined()
  expect(scoped.modelListing.update()).toBeUndefined()

  const ordinary = new AcpStructuredOptions()
  ordinary.adoptSession({
    configOptions: config('anthropic', 'sonnet').filter(({ id }) => id !== 'provider')
  })
  expect(ordinary.modelListing.start(false)?.models.map(({ id }) => id)).toEqual(['sonnet'])
  expect(ordinary.modelListing.start(true)?.relisted).toBe('reattached')
  expect(ordinary.modelListing.update()?.relisted).toBe('same-models')
})

it('replaces the saved Goose model only after a current child confirms the provider switch', async () => {
  const agent = new AcpScriptedAgent()
  const spec = GOOSE_LAUNCH_SPEC
  let host: StructuredAgentSessionHost | undefined
  let provider = 'anthropic'
  let model = 'sonnet'
  let mode = 'approve'
  let rejectSwitch = true
  const currentConfig = (): SessionConfigOption[] => [
    ...config(provider, model, provider === 'google' ? ['flash', 'pro'] : ['sonnet']),
    {
      id: 'mode',
      name: 'Mode',
      type: 'select',
      category: 'mode',
      currentValue: mode,
      options: ['approve', 'smart_approve', 'auto'].map((value) => ({ value, name: value }))
    }
  ]
  const writes: string[] = []
  const executedModels: string[] = []
  const writeSchema = z.object({ configId: z.string(), value: z.string() })
  agent.on('initialize', (frame) => agent.reply(frame, { protocolVersion: 1 }))
  agent.on('session/new', (frame) =>
    agent.reply(frame, { sessionId: 'mock-goose', configOptions: currentConfig() })
  )
  agent.on('session/set_config_option', (frame) => {
    const { configId, value } = writeSchema.parse(frame.params)
    if (configId === 'provider' && value === 'google') {
      writes.push('provider:google')
      if (rejectSwitch) {
        rejectSwitch = false
        agent.fail(frame, -32602, 'Provider is unavailable')
        return
      }
      provider = value
      model = 'flash'
    } else if (configId === 'model' && value === 'pro' && provider === 'google') {
      writes.push('model:pro')
      model = value
    } else if (configId === 'mode') {
      mode = value
    } else {
      agent.fail(frame, -32602, 'Option is not available')
      return
    }
    agent.reply(frame, { configOptions: currentConfig() })
  })
  agent.on('session/prompt', (frame) => {
    executedModels.push(model)
    agent.reply(frame, { stopReason: 'end_turn' })
  })
  const launch = async () => ({
    spec,
    command: 'mock-goose',
    prefixArgs: [],
    args: [],
    cwd: tmpdir(),
    env: {},
    envToDelete: [],
    fullAccess: false,
    version: '1.42.0',
    resume: null
  })
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: launch,
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 100,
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
      provider: 'goose',
      agent: 'goose',
      providerHandle: undefined,
      accountHome: { variable: 'GOOSE_PATH_ROOT', path: join(tmpdir(), 'mock-goose-account') }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  const sessionId = HOST_TEST_SESSION
  const fence = () => rig.store.getRecord(sessionId)!.lease.runtimeFence
  const pick = (key: string, value: string, expectedRuntimeFence = fence()) => {
    const fields = { key, value }
    const envelope = rig.envelope(fields, 'agentSession.setOption', hostTestOperationId())
    return rig.host.mutations.setOption(QUEUED_RIG_CALLER, {
      ...fields,
      envelope: { ...envelope, expectedRuntimeFence }
    })
  }
  const send = async () => {
    const { id, result } = rig.send('mock prompt', undefined, { fence: fence() })
    expect(await result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect((await rig.submission(id))?.dispatchState).toBe('accepted')
      expect(adapter.holdsDispatch(sessionId)).toBe(false)
    })
  }
  try {
    await send()
    expect((await rig.host.mutations.readOptions(sessionId)).current.model).toBe('sonnet')
    expect(await pick('modelProvider', 'google', fence() - 1)).toMatchObject({ ok: false })
    expect(writes).toEqual([])
    expect(await pick('modelProvider', 'google')).toMatchObject({
      ok: false,
      refusal: { details: { reason: 'optionRejected' } }
    })
    expect((await rig.host.mutations.readOptions(sessionId)).current.model).toBe('sonnet')
    expect(await pick('model', 'sonnet')).toMatchObject({ ok: true })
    await rig.host.mutations.readOptions(sessionId)
    expect(await pick('effort', 'low')).toMatchObject({ ok: true })
    const queuedId = hostTestOperationId()
    await rig.journal().queuedMessages.insert({
      messageId: queuedId,
      body: hostTestMessage(queuedId),
      unattended: false,
      holdReason: 'provider_switch',
      deliveryMode: 'queue',
      options: { model: 'sonnet' },
      optionsAgent: 'goose'
    })
    expect(await pick('modelProvider', 'google')).toMatchObject({
      ok: false,
      refusal: {
        message: expect.stringContaining('queued messages with a model or effort selection')
      }
    })
    expect(writes).toEqual(['provider:google'])
    await rig.journal().queuedMessages.returnStopped([queuedId])
    expect(await rig.journal().queuedMessages.get(queuedId)).toMatchObject({ state: 'returned' })
    vi.spyOn(rig.store, 'replaceSessionOptions').mockRejectedValueOnce(
      new Error('store unavailable')
    )
    await expect(pick('modelProvider', 'google')).rejects.toThrow('store unavailable')
    expect(rig.store.getRecord(sessionId)?.options).toMatchObject({
      model: 'sonnet',
      effort: 'low'
    })
    const retryId = hostTestOperationId()
    expect(await rig.sendNow(queuedId, retryId)).toMatchObject({
      ok: true,
      value: { submission: { clientMessageId: retryId, options: { model: 'flash' } } }
    })
    await eventually(async () => {
      const submission = await rig.submission(retryId)
      expect(
        submission?.dispatchState,
        JSON.stringify({
          submission,
          card: await rig.journal().queuedMessages.get(queuedId),
          frames: agent.frames
        })
      ).toBe('accepted')
      expect(executedModels).toEqual(['sonnet', 'flash'])
      expect(adapter.holdsDispatch(sessionId)).toBe(false)
    })
    const switched = await rig.host.mutations.readOptions(sessionId)
    expect(switched.modelProvider?.current).toBe('google')
    expect(switched.current.model).toBe('flash')
    expect(switched.models.map(({ id }) => id)).toEqual(['flash', 'pro'])
    expect(rig.store.getRecord(sessionId)?.options?.model).toBe('flash')
    expect(rig.store.getRecord(sessionId)?.options?.effort).toBeUndefined()
    expect(rig.store.getRecord(sessionId)?.options?.modelProvider).toBeUndefined()
    expect(await pick('model', 'pro')).toMatchObject({ ok: true })
    await send()
    expect(writes).toEqual(['provider:google', 'provider:google', 'model:pro'])
    expect(executedModels).toEqual(['sonnet', 'flash', 'pro'])
  } finally {
    await router.closeAll()
    await rig.dispose()
    agent.close()
  }
})
