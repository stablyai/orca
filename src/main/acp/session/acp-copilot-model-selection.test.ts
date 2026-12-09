import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { structuredAgentSessionCompactBody } from '../../native-chat/agent-session-wire/operations/structured-agent-session-command-turn'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const SESSION = 'copilot-session-1'
const SOL = 'gpt-6.2-sol'
const OTHER = 'gpt-6.1-sol'
const UNAVAILABLE_DEFAULT = 'claude-sonnet-5.5'
const AGENT_MODE = 'https://agentclientprotocol.com/protocol/session-modes#agent'
const PLAN_MODE = 'https://agentclientprotocol.com/protocol/session-modes#plan'
const setConfigSchema = z.object({ configId: z.string(), value: z.string() })
const setModelSchema = z.object({ modelId: z.string() })
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

type CopilotBehavior = {
  rejectModel?: string
  clampModelTo?: string
  omitModelControls?: boolean
  legacyModelControlOnly?: boolean
  driftDuringEffort?: boolean
  holdNextPrompt?: boolean
}

function selectOption(
  id: string,
  category: string,
  currentValue: string,
  options: [string, string][]
): SessionConfigOption {
  return {
    id,
    name: id,
    category,
    type: 'select',
    currentValue,
    options: options.map(([value, name]) => ({ value, name }))
  }
}

function copilotConfig(
  model: string,
  effort: string,
  permission = 'auto',
  omitModel = false
): SessionConfigOption[] {
  return [
    selectOption('mode', 'mode', AGENT_MODE, [
      [AGENT_MODE, 'Agent'],
      [PLAN_MODE, 'Plan']
    ]),
    selectOption('allow_all', 'permissions', permission, [
      ['off', 'Manual'],
      ['auto', 'Assisted'],
      ['on', 'Allow All']
    ]),
    ...(omitModel
      ? []
      : [
          selectOption('model', 'model', model, [
            [SOL, 'GPT-6.2 Sol'],
            [OTHER, 'GPT-6.1 Sol']
          ])
        ]),
    selectOption('reasoning_effort', 'thought_level', effort, [
      ['high', 'High'],
      ['low', 'Low']
    ])
  ]
}

async function openCopilotChat(behavior: CopilotBehavior = {}) {
  const spec = { ...acpLaunchSpecFor('copilot')!, resumePreference: 'resume' as const }
  const agents: { agent: AcpScriptedAgent; setModel: (model: string) => void }[] = []
  const executions: string[] = []
  const modelWrites: string[] = []
  let releaseHeldPrompt: (() => void) | null = null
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
      version: '1.0.122',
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
      const agent = new AcpScriptedAgent()
      let advertisedModel = SOL
      let executionModel = UNAVAILABLE_DEFAULT
      let effort = 'high'
      let permission = 'auto'
      const omitConfigModel = () =>
        Boolean(behavior.legacyModelControlOnly || behavior.omitModelControls)
      const openResult = () =>
        behavior.omitModelControls
          ? { sessionId: SESSION, configOptions: copilotConfig(SOL, effort, permission, true) }
          : {
              sessionId: SESSION,
              configOptions: copilotConfig(advertisedModel, effort, permission, omitConfigModel()),
              models: {
                currentModelId: advertisedModel,
                availableModels: [
                  { modelId: SOL, name: 'GPT-6.2 Sol' },
                  { modelId: OTHER, name: 'GPT-6.1 Sol' }
                ]
              }
            }

      agent.on('initialize', (req) =>
        agent.reply(req, {
          protocolVersion: 1,
          agentInfo: { name: 'copilot', version: '1.0.122' },
          agentCapabilities: { sessionCapabilities: { resume: {} } }
        })
      )
      for (const method of ['session/new', 'session/resume']) {
        agent.on(method, (req) => {
          executionModel = UNAVAILABLE_DEFAULT
          agent.reply(req, openResult())
        })
      }
      agent.on('session/set_config_option', (req) => {
        const { configId, value } = setConfigSchema.parse(req.params)
        if (configId === 'model') {
          modelWrites.push(`config:${value}`)
          if (behavior.rejectModel === value) {
            agent.fail(req, -32602, `Model "${value}" is not available.`)
            return
          }
          advertisedModel = behavior.clampModelTo ?? value
          executionModel = advertisedModel
        } else if (configId === 'reasoning_effort') {
          effort = value
          if (behavior.driftDuringEffort) {
            advertisedModel = OTHER
            executionModel = OTHER
          }
        } else if (configId === 'allow_all') {
          permission = value
        }
        agent.reply(req, {
          configOptions: copilotConfig(advertisedModel, effort, permission, omitConfigModel())
        })
      })
      agent.on('session/set_model', (req) => {
        const { modelId } = setModelSchema.parse(req.params)
        modelWrites.push(`model:${modelId}`)
        if (behavior.rejectModel === modelId) {
          agent.fail(req, -32602, `Model "${modelId}" is not available.`)
          return
        }
        advertisedModel = modelId
        executionModel = modelId
        agent.reply(req, {})
      })
      agent.on('session/prompt', (req) => {
        executions.push(executionModel)
        if (executionModel === UNAVAILABLE_DEFAULT && !behavior.omitModelControls) {
          agent.fail(req, -32602, `Model "${UNAVAILABLE_DEFAULT}" is not available.`)
          return
        }
        const finish = (stopReason: 'end_turn' | 'cancelled' = 'end_turn') => {
          if (stopReason === 'end_turn') {
            agent.notify('session/update', {
              sessionId: SESSION,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: `ok:${executionModel}` }
              }
            })
          }
          agent.reply(req, { stopReason })
        }
        if (behavior.holdNextPrompt) {
          behavior.holdNextPrompt = false
          releaseHeldPrompt = () => finish('cancelled')
          return
        }
        finish()
      })
      agents.push({
        agent,
        setModel: (model: string) => {
          advertisedModel = model
          executionModel = model
          agent.notify('session/update', {
            sessionId: SESSION,
            update: {
              sessionUpdate: 'config_option_update',
              configOptions: copilotConfig(model, effort, permission)
            }
          })
        }
      })
      return new FakeAcpChild(input, options, agent)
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
      provider: 'copilot',
      agent: 'copilot',
      providerHandle: undefined,
      accountHome: { variable: 'COPILOT_HOME', path: join(tmpdir(), 'copilot-account') }
    },
    hostDeps: { agents: registry, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agents.forEach(({ agent }) => agent.close())
  })

  const fence = () => rig.store.getRecord(HOST_TEST_SESSION)?.lease.runtimeFence ?? 1
  const send = (model?: string, delivery?: 'queue-if-active') =>
    rig.send(`prompt-${hostTestOperationId()}`, delivery, {
      fence: fence(),
      ...(model ? { carried: { model } } : {})
    })
  const compact = () => {
    const id = hostTestOperationId()
    const body = structuredAgentSessionCompactBody()
    return {
      id,
      result: rig.host.send(QUEUED_RIG_CALLER, {
        envelope: rig.envelope({ body }, 'agentSession.send', id),
        body
      })
    }
  }
  const complete = async (pending: { id: string; result: Promise<unknown> }) => {
    expect(await pending.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect((await rig.submission(pending.id))?.dispatchState).toBe('accepted')
      expect(rig.store.getRecord(HOST_TEST_SESSION)?.lease.claimStatus).toBe('live')
      expect(adapter.holdsDispatch(HOST_TEST_SESSION)).toBe(false)
    })
  }
  const expectRejected = async (
    pending: { id: string; result: Promise<unknown> },
    reasonSubstring: string
  ) => {
    expect(await pending.result).toMatchObject({ ok: true })
    await eventually(async () => {
      const sub = await rig.submission(pending.id)
      expect(sub).toMatchObject({ dispatchState: 'rejected' })
      expect(sub?.reason).toContain(reasonSubstring)
    })
  }
  const pickOption = async (key: string, value: string) => {
    expect(
      await rig.host.setOption(QUEUED_RIG_CALLER, {
        envelope: rig.envelope({ key, value }, 'agentSession.setOption', hostTestOperationId()),
        key,
        value
      })
    ).toMatchObject({ ok: true })
  }
  const notifyModelChange = async (model: string) => {
    agents.at(-1)!.setModel(model)
    await eventually(async () => {
      const opts = await adapter.readOptions({ sessionId: HOST_TEST_SESSION, fence: fence() })
      expect(opts.current.model).toBe(model)
    })
  }

  return {
    rig,
    adapter,
    executions,
    modelWrites,
    fence,
    send,
    compact,
    complete,
    expectRejected,
    pickOption,
    notifyModelChange,
    releasePrompt: () => {
      const release = releaseHeldPrompt
      releaseHeldPrompt = null
      release?.()
    }
  }
}

describe('Copilot ACP model confirmation before execution', () => {
  it('confirms the displayed model on first unpicked send without saving it, reuses proof, and reconfirms after resume and on compact', async () => {
    const chat = await openCopilotChat()

    await chat.complete(chat.send())
    expect(chat.modelWrites).toEqual([`config:${SOL}`])
    expect(chat.executions).toEqual([SOL])
    expect(chat.rig.store.getRecord(HOST_TEST_SESSION)?.options?.model).toBeUndefined()

    await chat.complete(chat.send())
    expect(chat.modelWrites).toEqual([`config:${SOL}`])
    expect(chat.executions).toEqual([SOL, SOL])

    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    await chat.complete(chat.send())
    expect(chat.modelWrites).toEqual([`config:${SOL}`, `config:${SOL}`])
    expect(chat.executions).toEqual([SOL, SOL, SOL])

    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    await chat.complete(chat.compact())
    expect(chat.modelWrites).toEqual([`config:${SOL}`, `config:${SOL}`, `config:${SOL}`])
    expect(chat.executions).toEqual([SOL, SOL, SOL, SOL])
  })

  it('writes the native setter when the user explicitly reselects the already-displayed model while idle', async () => {
    const chat = await openCopilotChat()
    await chat.complete(chat.send())

    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    await chat.pickOption('model', SOL)
    await chat.complete(chat.send())
    expect(chat.modelWrites).toEqual([`config:${SOL}`, `config:${SOL}`])

    await chat.notifyModelChange(OTHER)
    await chat.pickOption('model', OTHER)
    await eventually(() =>
      expect(chat.modelWrites).toEqual([`config:${SOL}`, `config:${SOL}`, `config:${OTHER}`])
    )
    await chat.complete(chat.send())
    expect(chat.modelWrites).toEqual([`config:${SOL}`, `config:${SOL}`, `config:${OTHER}`])
    expect(chat.executions).toEqual([SOL, SOL, OTHER])
  })

  it('confirms via session/set_model when Copilot exposes only models without a model config option', async () => {
    const chat = await openCopilotChat({ legacyModelControlOnly: true })
    await chat.complete(chat.send())
    await chat.complete(chat.send())
    expect(chat.modelWrites).toEqual([`model:${SOL}`])
    expect(chat.executions).toEqual([SOL, SOL])
  })

  it('prevents prompt and compact execution when the native setter fails, and allows a later explicit model switch', async () => {
    const chat = await openCopilotChat({ rejectModel: SOL })
    await chat.expectRejected(chat.send(), `Model "${SOL}" is not available`)
    await chat.expectRejected(chat.compact(), `Model "${SOL}" is not available`)
    expect(chat.executions).toEqual([])

    await chat.pickOption('model', OTHER)
    await chat.complete(chat.send())
    expect(chat.executions).toEqual([OTHER])
  })

  it('rejects sends when setConfigOption silently returns a different model and updates displayed state', async () => {
    const chat = await openCopilotChat({ clampModelTo: OTHER })
    await chat.expectRejected(chat.send(SOL), SOL)
    expect(chat.executions).toEqual([])
    const live = await chat.adapter.readOptions({
      sessionId: HOST_TEST_SESSION,
      fence: chat.fence()
    })
    expect(live.current.model).toBe(OTHER)
  })

  it('allows unpicked sessions without model controls while rejecting picked models or late-appearing models', async () => {
    const chat = await openCopilotChat({ omitModelControls: true })
    await chat.complete(chat.send())
    expect(chat.executions).toEqual([UNAVAILABLE_DEFAULT])

    // If a model appears after model-less preparation, commit must reject instead of running unconfirmed.
    await expect(
      chat.adapter.dispatch({
        sessionId: HOST_TEST_SESSION,
        fence: chat.fence(),
        clientMessageId: hostTestOperationId(),
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'late-model' }] },
        beforeDispatch: () => chat.notifyModelChange(SOL)
      })
    ).rejects.toMatchObject({ name: 'AgentSessionOptionRejectedError' })
    expect(chat.executions).toEqual([UNAVAILABLE_DEFAULT])

    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    await chat.pickOption('model', SOL)
    await chat.expectRejected(chat.send(), 'Reopen the chat and try again')
    await chat.expectRejected(chat.compact(), 'Reopen the chat and try again')
    expect(chat.executions).toEqual([UNAVAILABLE_DEFAULT])
  })

  it('invalidates confirmation on drift and rejects at commit or queued Send-now release', async () => {
    const behavior: CopilotBehavior = {}
    const chat = await openCopilotChat(behavior)
    await chat.complete(chat.send())

    await chat.notifyModelChange(OTHER)
    await chat.complete(chat.send(SOL))
    expect(chat.modelWrites).toEqual([`config:${SOL}`, `config:${SOL}`])

    behavior.driftDuringEffort = true
    await chat.pickOption('effort', 'low')
    await chat.expectRejected(chat.send(SOL), 'Try again to confirm the selected model')
    expect(chat.executions).toEqual([SOL, SOL])

    behavior.driftDuringEffort = false
    await chat.complete(chat.send(SOL))
    await expect(
      chat.adapter.dispatch({
        sessionId: HOST_TEST_SESSION,
        fence: chat.fence(),
        clientMessageId: hostTestOperationId(),
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'race' }] },
        executionOptions: { model: SOL },
        beforeDispatch: () => chat.notifyModelChange(OTHER)
      })
    ).rejects.toMatchObject({
      name: 'AgentSessionOptionRejectedError',
      message: expect.stringContaining('Try again to confirm the selected model')
    })

    // Queued Send-now steer must be rejected on release if model drifts while the active turn finishes.
    await chat.complete(chat.send(SOL))
    behavior.holdNextPrompt = true
    const active = chat.send(SOL)
    expect(await active.result).toMatchObject({ ok: true })
    await eventually(() => expect(chat.executions).toHaveLength(5))
    const queuedRes = await chat.send(SOL, 'queue-if-active').result
    if (!queuedRes.ok || !('queued' in queuedRes.value)) {
      throw new Error('expected queued draft')
    }
    const draftId = queuedRes.value.queued.messageId
    expect(await chat.rig.sendNow(draftId)).toMatchObject({ ok: true })
    await eventually(() => expect(chat.adapter.heldSends(HOST_TEST_SESSION)?.size).toBe(1))
    await chat.notifyModelChange(OTHER)
    chat.releasePrompt()
    await chat.complete(active)
    await eventually(async () => {
      const sub = await chat.rig.handoff(draftId)
      expect(sub).toMatchObject({ dispatchState: 'rejected' })
      expect(sub?.reason).toContain('Try again to confirm the selected model')
    })
    expect(chat.executions).toEqual([SOL, SOL, SOL, SOL, SOL])
  })
})
