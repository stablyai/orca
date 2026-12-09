import { mkdtemp, rm } from 'node:fs/promises'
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
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const SOL = 'gpt-6.2-sol'
const OTHER = 'gpt-6.1-sol'
const UNAVAILABLE = 'claude-sonnet-5.5'
const SESSION = 'synthetic-copilot-session'
const SetConfig = z.object({ configId: z.string(), value: z.string() })
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

function configFor(model: string) {
  return [
    {
      id: 'mode',
      category: 'mode',
      name: 'Mode',
      type: 'select' as const,
      currentValue: 'default',
      options: [{ value: 'default', name: 'Default' }]
    },
    {
      id: 'model',
      category: 'model',
      name: 'Model',
      type: 'select' as const,
      currentValue: model,
      options: [SOL, OTHER].map((value) => ({ value, name: value }))
    },
    {
      id: 'effort',
      category: 'thought_level',
      name: 'Effort',
      type: 'select' as const,
      currentValue: 'high',
      options: [
        { value: 'high', name: 'High' },
        { value: 'low', name: 'Low' }
      ]
    }
  ]
}

async function openChat(
  provider: 'copilot' | 'qwen-code' = 'copilot',
  modelControls: 'available' | 'missing' = 'available'
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-copilot-model-'))
  const spec = { ...acpLaunchSpecFor(provider)!, resumePreference: 'resume' as const }
  const agents: AcpScriptedAgent[] = []
  const executions: string[] = []
  let refuseModel = false
  let missingModelControls = modelControls === 'missing'
  let driftDuringEffort = false
  let changeModel: (model: string) => void = () => {
    throw new Error('Agent not connected')
  }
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
      cwd: root,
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
    dataDirectory: root,
    readProcessStartTime: async () => 1,
    connect: (input, options) => {
      const agent = new AcpScriptedAgent()
      let reported = SOL
      let executing = provider === 'copilot' ? UNAVAILABLE : SOL
      const response = () => ({
        configOptions: configFor(reported).filter(
          (option) => !missingModelControls || option.category !== 'model'
        ),
        ...(!missingModelControls
          ? {
              models: {
                currentModelId: reported,
                availableModels: [SOL, OTHER].map((modelId) => ({ modelId, name: modelId }))
              }
            }
          : {})
      })
      changeModel = (model) => {
        executing = reported = model
        agent.notify('session/update', {
          sessionId: SESSION,
          update: {
            sessionUpdate: 'config_option_update',
            configOptions: configFor(model)
          }
        })
      }
      agent.on('initialize', (frame) =>
        agent.reply(frame, {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { resume: {} } }
        })
      )
      agent.on('session/new', (frame) => agent.reply(frame, { sessionId: SESSION, ...response() }))
      agent.on('session/resume', (frame) => agent.reply(frame, response()))
      agent.on('session/set_config_option', (frame) => {
        const { configId, value } = SetConfig.parse(frame.params)
        if (configId === 'model') {
          if (refuseModel) {
            agent.fail(frame, -32602, 'Synthetic model setter refused')
            return
          }
          executing = reported = value
        }
        if (configId === 'effort' && driftDuringEffort) {
          driftDuringEffort = false
          changeModel(OTHER)
        }
        agent.reply(frame, { configOptions: configFor(reported) })
      })
      agent.on('session/prompt', (frame) => {
        executions.push(executing)
        if (executing === UNAVAILABLE) {
          agent.fail(frame, -32603, `Model "${executing}" is not available`)
          return
        }
        agent.reply(frame, { stopReason: 'end_turn' })
      })
      agents.push(agent)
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
      provider,
      agent: provider,
      providerHandle: undefined,
      accountHome: { variable: provider === 'copilot' ? 'COPILOT_HOME' : 'QWEN_HOME', path: root }
    },
    hostDeps: { agents: registry, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agents.forEach((agent) => agent.close())
    await rm(root, { recursive: true, force: true })
  })
  const send = (model?: string) =>
    rig.send('Synthetic model confirmation.', undefined, {
      carried: model ? { model } : {},
      fence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    })
  const compact = () => {
    const id = hostTestOperationId()
    return {
      id,
      result: rig.host.conversationCommand(QUEUED_RIG_CALLER, {
        envelope: {
          ...rig.envelope({ command: 'compact' }, 'agentSession.conversationCommand', id),
          expectedRuntimeFence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
        },
        command: 'compact'
      })
    }
  }
  const complete = async (sent: ReturnType<typeof send> | ReturnType<typeof compact>) => {
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(async () => {
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({
              body: expect.objectContaining({
                kind: 'turn',
                userItemId: agentJournalSubmissionKey(sent.id),
                state: 'completed'
              })
            })
          ])
        }
      })
    })
  }
  const modelWrites = (agent = agents[0]!) =>
    agent.frames.filter(
      (frame) =>
        frame.method === 'session/set_config_option' &&
        SetConfig.parse(frame.params).configId === 'model'
    )
  return {
    rig,
    adapter,
    agents,
    executions,
    send,
    compact,
    complete,
    modelWrites,
    changeModel: (model: string) => changeModel(model),
    omitModelControls: () => {
      missingModelControls = true
    },
    driftDuringEffort: () => {
      driftDuringEffort = true
    },
    openIdle: async () => {
      await eventually(() =>
        expect(rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)?.child?.phase).toBe(
          'ready'
        )
      )
      return rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    },
    refuseModel: (value: boolean) => {
      refuseModel = value
    }
  }
}

describe('Copilot reported and executing model agreement', () => {
  it('confirms the reported default before first send and again after resume', async () => {
    const chat = await openChat()
    await chat.complete(chat.send())
    expect(chat.executions).toEqual([SOL])
    expect(chat.rig.store.getRecord(HOST_TEST_SESSION)!.options?.model).toBeUndefined()
    expect(chat.modelWrites()).toHaveLength(1)
    const first = chat.agents[0]!
    expect(
      first.frames.findIndex((frame) => frame.method === 'session/set_config_option')
    ).toBeLessThan(first.frames.findIndex((frame) => frame.method === 'session/prompt'))
    await chat.complete(chat.send(SOL))
    expect(chat.modelWrites()).toHaveLength(1)
    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    await chat.complete(chat.send(SOL))
    expect(chat.agents).toHaveLength(2)
    expect(chat.modelWrites(chat.agents[1]!)).toHaveLength(1)
    expect(chat.agents[1]!.frames.some((frame) => frame.method === 'session/resume')).toBe(true)
    expect(chat.executions).toEqual([SOL, SOL, SOL])
  })

  it('applies same-model and different-model explicit selections', async () => {
    const chat = await openChat()
    await chat.complete(chat.send(SOL))
    expect(chat.executions).toEqual([SOL])
    await chat.complete(chat.send(OTHER))
    expect(chat.executions).toEqual([SOL, OTHER])
    expect(chat.modelWrites().map((frame) => SetConfig.parse(frame.params).value)).toEqual([
      SOL,
      OTHER
    ])
  })

  it('writes an idle same-model pick before the first prompt', async () => {
    const chat = await openChat()
    const fence = await chat.openIdle()
    expect(chat.executions).toEqual([])
    await chat.adapter.setOption({ sessionId: HOST_TEST_SESSION, fence, key: 'model', value: SOL })
    expect(chat.modelWrites()).toHaveLength(1)
    await chat.complete(chat.send())
    expect(chat.executions).toEqual([SOL])
    expect(chat.modelWrites()).toHaveLength(1)
  })

  it('blocks the prompt when confirmation fails and waits for another user send', async () => {
    const chat = await openChat()
    chat.refuseModel(true)
    const failed = chat.send()
    expect(await failed.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(failed.id)).toMatchObject({ dispatchState: 'rejected' })
    })
    expect(chat.executions).toEqual([])
    expect(chat.modelWrites()).toHaveLength(1)
    expect(chat.agents).toHaveLength(1)
    chat.refuseModel(false)
    await chat.complete(chat.send(SOL))
    expect(chat.executions).toEqual([SOL])
    expect(chat.modelWrites()).toHaveLength(2)
  })

  it.each(['available', 'missing'] as const)(
    'leaves a generic ACP provider default unsent with %s model controls',
    async (controls) => {
      const chat = await openChat('qwen-code', controls)
      await chat.complete(chat.send())
      await chat.complete(chat.compact())
      expect(chat.executions).toEqual([SOL, SOL])
      expect(chat.modelWrites()).toEqual([])
    }
  )

  it('rejects an unpicked Copilot send when no model is reported', async () => {
    const chat = await openChat('copilot', 'missing')
    const failed = chat.send()
    expect(await failed.result).toMatchObject({ ok: true })
    await eventually(async () =>
      expect(await chat.rig.submission(failed.id)).toMatchObject({ dispatchState: 'rejected' })
    )
    expect(chat.executions).toEqual([])
  })

  it.each([undefined, OTHER])(
    'confirms the %s model before compacting a resumed chat',
    async (model) => {
      const chat = await openChat()
      await chat.complete(chat.send())
      if (model) {
        expect(
          await chat.rig.host.setOption(QUEUED_RIG_CALLER, {
            envelope: chat.rig.envelope(
              { key: 'model', value: model },
              'agentSession.setOption',
              hostTestOperationId()
            ),
            key: 'model',
            value: model
          })
        ).toMatchObject({ ok: true })
      }
      await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
      await chat.complete(chat.compact())
      expect(chat.executions).toEqual([SOL, model ?? SOL])
      const resumed = chat.agents[1]!
      expect(resumed.frames.some((frame) => frame.method === 'session/resume')).toBe(true)
      expect(chat.modelWrites(resumed).map((frame) => SetConfig.parse(frame.params).value)).toEqual(
        [model ?? SOL]
      )
      expect(resumed.frames.find((frame) => frame.method === 'session/prompt')).toMatchObject({
        params: { prompt: [{ type: 'text', text: '/compact' }] }
      })
      await chat.complete(chat.compact())
      expect(chat.modelWrites(resumed)).toHaveLength(1)
    }
  )

  it('does not send a compact prompt when model confirmation fails', async () => {
    const chat = await openChat()
    await chat.openIdle()
    chat.refuseModel(true)
    const failed = chat.compact()
    expect(await failed.result).toMatchObject({ ok: true })
    expect(await chat.rig.submission(failed.id)).toMatchObject({ dispatchState: 'rejected' })
    expect(chat.executions).toEqual([])
    expect(chat.modelWrites()).toHaveLength(1)
    chat.refuseModel(false)
    await chat.complete(chat.compact())
    expect(chat.executions).toEqual([SOL])
    expect(chat.modelWrites()).toHaveLength(2)
  })

  it.each(['send', 'compact'] as const)(
    'rejects %s when a resumed session omits model controls',
    async (operation) => {
      const chat = await openChat()
      await chat.complete(chat.send())
      expect(
        await chat.rig.host.setOption(QUEUED_RIG_CALLER, {
          envelope: chat.rig.envelope(
            { key: 'model', value: SOL },
            'agentSession.setOption',
            hostTestOperationId()
          ),
          key: 'model',
          value: SOL
        })
      ).toMatchObject({ ok: true })
      await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
      chat.omitModelControls()
      const failed = operation === 'send' ? chat.send(SOL) : chat.compact()
      expect(await failed.result).toMatchObject({ ok: true })
      await eventually(async () =>
        expect(await chat.rig.submission(failed.id)).toMatchObject({ dispatchState: 'rejected' })
      )
      expect(chat.executions).toEqual([SOL])
    }
  )

  it.each([SOL, OTHER])(
    'keeps execution on an explicit model after a native %s report',
    async (reported) => {
      const chat = await openChat()
      await chat.complete(chat.send())
      chat.changeModel(reported)
      await chat.complete(chat.send(SOL))
      expect(chat.executions).toEqual([SOL, SOL])
      expect(chat.modelWrites()).toHaveLength(reported === SOL ? 1 : 2)
    }
  )

  it('invalidates model confirmation when the agent changes models during an effort write', async () => {
    const chat = await openChat()
    await chat.complete(chat.send())
    chat.driftDuringEffort()
    await chat.adapter.setOption({
      sessionId: HOST_TEST_SESSION,
      fence: chat.rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence,
      key: 'effort',
      value: 'low'
    })
    await chat.complete(chat.send(SOL))
    expect(chat.executions).toEqual([SOL, SOL])
    expect(chat.modelWrites()).toHaveLength(2)
  })

  it('rejects a send if its effort write changes the confirmed model', async () => {
    const chat = await openChat()
    await chat.complete(chat.send())
    expect(
      await chat.rig.host.setOption(QUEUED_RIG_CALLER, {
        envelope: chat.rig.envelope(
          { key: 'effort', value: 'low' },
          'agentSession.setOption',
          hostTestOperationId()
        ),
        key: 'effort',
        value: 'low'
      })
    ).toMatchObject({ ok: true })
    chat.driftDuringEffort()
    const failed = chat.send(SOL)
    expect(await failed.result).toMatchObject({ ok: true })
    await eventually(async () =>
      expect(await chat.rig.submission(failed.id)).toMatchObject({ dispatchState: 'rejected' })
    )
    expect(chat.executions).toEqual([SOL])
    await chat.complete(chat.send(SOL))
    expect(chat.executions).toEqual([SOL, SOL])
  })
})
