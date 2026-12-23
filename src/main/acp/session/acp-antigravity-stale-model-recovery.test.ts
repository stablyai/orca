import { AGY_HOST_SELECTION } from '../../antigravity/agy-account-selection'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_SESSION,
  hostTestSendParams
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { ANTIGRAVITY_LOST_MODELS_MESSAGE } from '../acp-dialects/antigravity-executor-error'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'
import { splitAccountNote, withAccountNote } from './start/acp-restart-account'
import { acpLaunchNote } from '../process/acp-kept-launch-permission'

const SESSION = 'native-antigravity-session'
const PROMPT = 'session/prompt'
const NEON = 'gemini-4-neon'
const HYDROGEN = 'gemini-4-hydrogen'
const RETIRED = 'gemini-4-retired'

const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

function configFor(currentValue: string, models: readonly string[]) {
  return [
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
      currentValue,
      options: models.map((value) => ({ value, name: value }))
    }
  ]
}

function answerWithNeon(agent: AcpScriptedAgent) {
  const configOptions = configFor(NEON, [HYDROGEN, NEON])
  agent.on('session/new', (frame) => agent.reply(frame, { sessionId: SESSION, configOptions }))
  agent.on('session/resume', (frame) => agent.reply(frame, { configOptions }))
  agent.on('session/set_config_option', (frame) => agent.reply(frame, { configOptions }))
}

function notifyMissingPlanModel(agent: AcpScriptedAgent, messageId: string) {
  agent.notify('session/update', {
    sessionId: SESSION,
    update: {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: {
        type: 'text',
        text: '\n⚠ failed to construct executor: plan model not specified; you must specify a valid model\n'
      }
    }
  })
}

async function openAntigravityChat(
  configure: (agent: AcpScriptedAgent, index: number) => void,
  prepare?: () => Promise<{ key: string; target: string }>
) {
  const spec = { ...acpLaunchSpecFor('antigravity')!, resumePreference: 'resume' as const }
  if (prepare) {
    spec.account = { ...spec.account, prepare }
  }
  const agents: AcpScriptedAgent[] = []
  const children: FakeAcpChild[] = []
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
      const index = agents.length
      next.on('initialize', (req) =>
        next.reply(req, {
          protocolVersion: 1,
          agentCapabilities: { sessionCapabilities: { resume: {} } }
        })
      )
      configure(next, index)
      agents.push(next)
      const child = new FakeAcpChild(input, options, next)
      children.push(child)
      return child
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
  const request = async (target: AcpScriptedAgent, method: string, index = 0) => {
    const frames = () => target.frames.filter((frame) => frame.method === method)
    await vi.waitFor(() => expect(frames(), JSON.stringify(target.frames)).toHaveLength(index + 1))
    return frames()[index]!
  }
  const send = (text: string, model: string, effort?: string) =>
    rig.send(text, undefined, {
      carried: { model, ...(effort ? { effort } : {}) },
      fence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    })
  const finishTurn = async (target: AcpScriptedAgent, messageId: string) => {
    const prompt = await request(target, PROMPT)
    target.reply(prompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({
              body: expect.objectContaining({
                kind: 'turn',
                userItemId: agentJournalSubmissionKey(messageId),
                state: 'completed'
              })
            })
          ])
        }
      })
    })
  }
  return { rig, agents, children, request, send, finishTurn }
}

describe('Antigravity degraded model list recovery', () => {
  it('recycles a degraded resumed child once and delivers the same message with the saved model', async () => {
    const chat = await openAntigravityChat((agent, index) => {
      const degraded = index === 1
      const configOptions = degraded
        ? configFor(HYDROGEN, [HYDROGEN])
        : configFor(NEON, [HYDROGEN, NEON])
      agent.on('session/new', (frame) => agent.reply(frame, { sessionId: SESSION, configOptions }))
      agent.on('session/resume', (frame) => agent.reply(frame, { configOptions }))
      agent.on('session/set_config_option', (frame) => {
        const params = frame.params
        if (
          degraded &&
          typeof params === 'object' &&
          params &&
          'value' in params &&
          params.value === NEON
        ) {
          agent.fail(frame, -32602, 'Invalid params', { details: `Unknown model ID: ${NEON}` })
          return
        }
        agent.reply(frame, { configOptions })
      })
    })

    const initial = chat.send('Start with Neon.', NEON)
    expect(await initial.result).toMatchObject({ ok: true })
    await chat.finishTurn(chat.agents[0]!, initial.id)
    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')

    const followUp = chat.send('Continue with Neon.', NEON)
    expect(await followUp.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(followUp.id)).toMatchObject({
        dispatchState: 'accepted',
        options: { model: NEON }
      })
    })

    expect(chat.agents).toHaveLength(3)
    const degradedAgent = chat.agents[1]!
    const freshAgent = chat.agents[2]!
    expect(chat.children[1]!.exited).toBe(true)
    expect(degradedAgent.frames).toContainEqual(
      expect.objectContaining({
        method: 'session/set_config_option',
        params: expect.objectContaining({ configId: 'model', value: NEON })
      })
    )
    expect(degradedAgent.frames.some(({ method }) => method === PROMPT)).toBe(false)
    const resume = await chat.request(freshAgent, 'session/resume')
    expect(resume.params).toMatchObject({ sessionId: SESSION })
    const prompt = await chat.request(freshAgent, PROMPT)
    expect(prompt.params).toMatchObject({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Continue with Neon.' }]
    })
    freshAgent.reply(prompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      const history = await chat.rig.host.history({
        sessionId: HOST_TEST_SESSION,
        direction: 'tail'
      })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({
              body: expect.objectContaining({
                kind: 'turn',
                userItemId: agentJournalSubmissionKey(followUp.id),
                state: 'completed'
              })
            })
          ])
        }
      })
      expect(
        history.ok &&
          history.page.items.some(
            (item) => item.body.kind === 'status' && item.body.tone === 'error'
          )
      ).toBe(false)
    })
  })

  it('bounds recycle to one retry and fails cleanly when a model ID is genuinely unknown', async () => {
    const chat = await openAntigravityChat((agent) => {
      const configOptions = configFor(HYDROGEN, [HYDROGEN])
      agent.on('session/new', (frame) => agent.reply(frame, { sessionId: SESSION, configOptions }))
      agent.on('session/resume', (frame) => agent.reply(frame, { configOptions }))
      agent.on('session/set_config_option', (frame) => {
        const params = frame.params
        if (typeof params === 'object' && params && 'value' in params && params.value === RETIRED) {
          agent.fail(frame, -32602, 'Invalid params', { details: `Unknown model ID: ${RETIRED}` })
          return
        }
        agent.reply(frame, { configOptions })
      })
    })

    const initial = chat.send('Start on Hydrogen.', HYDROGEN)
    expect(await initial.result).toMatchObject({ ok: true })
    await chat.finishTurn(chat.agents[0]!, initial.id)

    const invalid = chat.send('Try retired model.', RETIRED)
    expect(await invalid.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(invalid.id)).toMatchObject({
        dispatchState: 'rejected',
        reason: expect.stringContaining(`Unknown model ID: ${RETIRED}`)
      })
    })

    // Recycled once (initial child + 1 replacement), never looped.
    expect(chat.agents).toHaveLength(2)
    expect(chat.children[0]!.exited).toBe(true)
    expect(chat.children[1]!.exited).toBe(false)
    expect(chat.agents[1]!.frames.some(({ method }) => method === PROMPT)).toBe(false)
  })

  it('recycles once when a degraded child refuses a colon-suffixed gateway variant', async () => {
    const COLON_FAMILY = 'magpie/copilot/claude-opus-4-6'
    const COLON_LOW = `${COLON_FAMILY}:low`
    const COLON_HIGH = `${COLON_FAMILY}:high`
    const chat = await openAntigravityChat((agent, index) => {
      const degraded = index === 1
      let current = degraded ? HYDROGEN : COLON_LOW
      const models = [HYDROGEN, COLON_LOW, COLON_HIGH]
      agent.on('session/new', (frame) =>
        agent.reply(frame, { sessionId: SESSION, configOptions: configFor(current, models) })
      )
      agent.on('session/resume', (frame) =>
        agent.reply(frame, { configOptions: configFor(current, models) })
      )
      agent.on('session/set_config_option', (frame) => {
        const params = frame.params
        const nextValue =
          typeof params === 'object' &&
          params &&
          'value' in params &&
          typeof params.value === 'string'
            ? params.value
            : undefined
        if (degraded && (nextValue === COLON_LOW || nextValue === COLON_HIGH)) {
          agent.fail(frame, -32602, 'Invalid params', { details: `Unknown model ID: ${nextValue}` })
          return
        }
        if (nextValue) {
          current = nextValue
        }
        agent.reply(frame, { configOptions: configFor(current, models) })
      })
    })

    const initial = chat.send('Start on colon variant.', COLON_FAMILY, 'high')
    expect(await initial.result).toMatchObject({ ok: true })
    await chat.finishTurn(chat.agents[0]!, initial.id)
    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')

    const followUp = chat.send('Continue on colon variant.', COLON_FAMILY, 'high')
    expect(await followUp.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(followUp.id)).toMatchObject({
        dispatchState: 'accepted',
        options: { model: COLON_FAMILY, effort: 'high' }
      })
    })

    expect(chat.agents).toHaveLength(3)
    expect(chat.children[1]!.exited).toBe(true)
    const freshAgent = chat.agents[2]!
    await chat.finishTurn(freshAgent, followUp.id)
    expect(freshAgent.frames).toContainEqual(
      expect.objectContaining({
        method: 'session/set_config_option',
        params: expect.objectContaining({ configId: 'model', value: COLON_HIGH })
      })
    )
  })

  it('retires a wedged child when an unprompted reactive-wakeup turn settles a missing plan model notice', async () => {
    const chat = await openAntigravityChat(answerWithNeon)

    const initial = chat.send('Start bot.', NEON)
    expect(await initial.result).toMatchObject({ ok: true })
    await chat.finishTurn(chat.agents[0]!, initial.id)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      notifyMissingPlanModel(chat.agents[0]!, 'step-9')
      vi.advanceTimersByTime(20_000)
    } finally {
      vi.useRealTimers()
    }

    await eventually(() => {
      expect(chat.children[0]!.exited).toBe(true)
    })

    const next = chat.send('Continue after wakeup failure.', NEON)
    expect(await next.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(next.id)).toMatchObject({
        dispatchState: 'accepted'
      })
    })
    expect(chat.agents).toHaveLength(2)
    await chat.finishTurn(chat.agents[1]!, next.id)
  })

  it('retires the wedged child without writing a prompt if a send arrives before wakeup quiet expires', async () => {
    const chat = await openAntigravityChat(answerWithNeon)

    const initial = chat.send('Start bot.', NEON)
    expect(await initial.result).toMatchObject({ ok: true })
    await chat.finishTurn(chat.agents[0]!, initial.id)

    notifyMissingPlanModel(chat.agents[0]!, 'step-10')
    await eventually(async () => {
      const history = await chat.rig.host.history({
        sessionId: HOST_TEST_SESSION,
        direction: 'tail'
      })
      expect(
        history.ok &&
          history.page.items.some(
            (item) => item.body.kind === 'turn' && item.body.state === 'running'
          )
      ).toBe(true)
    })

    const promptsBefore = chat.agents[0]!.frames.filter(({ method }) => method === PROMPT).length
    const interrupted = chat.send('Send while wakeup failure pending.', NEON)
    expect(await interrupted.result).toMatchObject({ ok: true })

    await eventually(() => {
      expect(chat.children[0]!.exited).toBe(true)
    })
    await eventually(async () => {
      const history = await chat.rig.host.history({
        sessionId: HOST_TEST_SESSION,
        direction: 'tail'
      })
      expect(
        history.ok &&
          history.page.queuedMessages?.some(
            (card) => card.messageId === interrupted.id && card.state === 'returned'
          )
      ).toBe(true)
    })
    expect(chat.agents[0]!.frames.filter(({ method }) => method === PROMPT)).toHaveLength(
      promptsBefore
    )

    // Retrying the returned message spawns a fresh child and delivers it cleanly.
    expect(await chat.rig.sendNow(interrupted.id)).toMatchObject({ ok: true })
    await eventually(() => {
      expect(chat.agents).toHaveLength(2)
    })
    const prompt = await chat.request(chat.agents[1]!, PROMPT)
    expect(prompt.params).toMatchObject({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Send while wakeup failure pending.' }]
    })
    chat.agents[1]!.reply(prompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      const history = await chat.rig.host.history({
        sessionId: HOST_TEST_SESSION,
        direction: 'tail'
      })
      expect(
        history.ok &&
          history.page.items.some(
            (item) =>
              item.body.kind === 'turn' &&
              item.body.state === 'completed' &&
              item.body.outcome === 'success' &&
              item.body.userItemId !== agentJournalSubmissionKey(initial.id)
          )
      ).toBe(true)
    })
  })

  it('refuses to prompt a resumed agy that lists no models, stops it without auto-retry, and delivers once on resend', async () => {
    const modeOnlyConfig = [
      {
        id: 'mode',
        name: 'Mode',
        category: 'mode',
        type: 'select' as const,
        currentValue: 'default',
        options: [
          { value: 'default', name: 'Default' },
          { value: 'accept-edits', name: 'Accept edits' },
          { value: 'plan', name: 'Plan' }
        ]
      }
    ]
    const netCutModes = {
      currentModeId: 'default',
      availableModes: [
        { id: 'default', name: 'Default' },
        { id: 'accept-edits', name: 'Accept edits' },
        { id: 'plan', name: 'Plan' }
      ]
    }
    const netUpModels = {
      currentModelId: `${HYDROGEN}-low`,
      availableModels: [
        { modelId: `${HYDROGEN}-low`, name: 'Gemini 4 Hydrogen (Low)' },
        { modelId: `${NEON}-low`, name: 'Gemini 4 Neon (Low)' },
        { modelId: `${NEON}-high`, name: 'Gemini 4 Neon (High)' }
      ]
    }
    const netUpConfig = (model: string, effort: string) => [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select' as const,
        currentValue: model,
        options: [
          { value: HYDROGEN, name: 'Gemini 4 Hydrogen' },
          { value: NEON, name: 'Gemini 4 Neon' }
        ]
      },
      {
        id: 'thought_level',
        name: 'Thinking Level',
        category: 'thought_level',
        type: 'select' as const,
        currentValue: effort,
        options: [
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' }
        ]
      },
      ...modeOnlyConfig
    ]

    const chat = await openAntigravityChat((agent, index) => {
      if (index === 1) {
        // Captured agy 1.5.30 network-cut session/resume shape: no models, mode-only configOptions.
        agent.on('session/resume', (frame) =>
          agent.reply(frame, {
            sessionId: SESSION,
            modes: netCutModes,
            configOptions: modeOnlyConfig
          })
        )
        agent.on('session/set_config_option', (frame) =>
          agent.reply(frame, { configOptions: modeOnlyConfig })
        )
        return
      }
      const state = { model: HYDROGEN, effort: 'low' }
      agent.on('session/new', (frame) =>
        agent.reply(frame, {
          sessionId: SESSION,
          models: netUpModels,
          modes: netCutModes,
          configOptions: netUpConfig(state.model, state.effort)
        })
      )
      agent.on('session/resume', (frame) =>
        agent.reply(frame, {
          sessionId: SESSION,
          models: netUpModels,
          modes: netCutModes,
          configOptions: netUpConfig(state.model, state.effort)
        })
      )
      agent.on('session/set_config_option', (frame) => {
        const params = frame.params
        if (typeof params === 'object' && params && 'configId' in params && 'value' in params) {
          if (params.configId === 'model' && typeof params.value === 'string') {
            state.model = params.value
          }
          if (params.configId === 'thought_level' && typeof params.value === 'string') {
            state.effort = params.value
          }
        }
        agent.reply(frame, { configOptions: netUpConfig(state.model, state.effort) })
      })
    })

    const initial = chat.send('Start on Neon high.', NEON, 'high')
    expect(await initial.result).toMatchObject({ ok: true })
    await chat.finishTurn(chat.agents[0]!, initial.id)
    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')

    const followUp = chat.send('Continue after restart.', NEON, 'high')
    expect(await followUp.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(chat.children[1]?.exited).toBe(true)
      const history = await chat.rig.host.history({
        sessionId: HOST_TEST_SESSION,
        direction: 'tail'
      })
      expect(history.ok).toBe(true)
      if (!history.ok) {
        return
      }
      expect(history.page.queuedMessages).toContainEqual(
        expect.objectContaining({ messageId: followUp.id, state: 'returned' })
      )
      expect(history.page.items).toContainEqual(
        expect.objectContaining({
          body: expect.objectContaining({
            kind: 'status',
            tone: 'error',
            failure: {
              kind: 'startFailed',
              detail: { text: ANTIGRAVITY_LOST_MODELS_MESSAGE, audience: 'person' }
            }
          })
        })
      )
    })

    // First resumed child never got a prompt or mode write, was stopped, and was not auto-retried.
    expect(chat.agents).toHaveLength(2)
    expect(chat.agents[1]!.frames.some(({ method }) => method === PROMPT)).toBe(false)
    expect(
      chat.agents[1]!.frames.some(({ method }) => method === 'session/set_config_option')
    ).toBe(false)

    // Sending again once models are listed restores model + effort and delivers the same message once.
    expect(await chat.rig.sendNow(followUp.id)).toMatchObject({ ok: true })
    await eventually(() => {
      expect(chat.agents).toHaveLength(3)
    })
    const recovered = chat.agents[2]!
    const prompt = await chat.request(recovered, PROMPT)
    expect(prompt.params).toMatchObject({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Continue after restart.' }]
    })
    expect(recovered.frames).toContainEqual(
      expect.objectContaining({
        method: 'session/set_config_option',
        params: expect.objectContaining({ configId: 'model', value: NEON })
      })
    )
    expect(recovered.frames).toContainEqual(
      expect.objectContaining({
        method: 'session/set_config_option',
        params: expect.objectContaining({ configId: 'thought_level', value: 'high' })
      })
    )
    recovered.reply(prompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      const history = await chat.rig.host.history({
        sessionId: HOST_TEST_SESSION,
        direction: 'tail'
      })
      expect(
        history.ok &&
          history.page.items.some(
            (item) =>
              item.body.kind === 'turn' &&
              item.body.state === 'completed' &&
              item.body.outcome === 'success' &&
              item.body.userItemId !== agentJournalSubmissionKey(initial.id)
          )
      ).toBe(true)
    })
    expect(recovered.frames.filter(({ method }) => method === PROMPT)).toHaveLength(1)
  })
})

it.each(['switch', 'repair', 'joined', 'during preparation'])(
  'binds a restart continuation to its admitted Antigravity account (%s)',
  async (scenario) => {
    const select = (id: string | null) =>
      AGY_HOST_SELECTION.note({ selectedAccountId: id, accounts: [] })
    select('a')
    try {
      let admitted = false
      const { rig, agents } = await openAntigravityChat(answerWithNeon, async () => {
        const key = AGY_HOST_SELECTION.current() ?? ''
        if (admitted && scenario === 'during preparation') {
          select('b')
        }
        return { key, target: key }
      })
      if (scenario !== 'joined') {
        await rig.host.close(HOST_TEST_SESSION, 'evict')
      }
      const params = hostTestSendParams('Continue after restart')
      params.envelope.expectedRuntimeFence =
        rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
      const continuation = {
        ...params,
        continuation: true as const,
        admitted: () => {
          admitted = true
          if (scenario === 'repair') {
            AGY_HOST_SELECTION.prepared({ key: '', target: 'a', failure: 'transient' })
            AGY_HOST_SELECTION.prepared({ key: 'a', target: 'a' })
          } else if (scenario === 'joined') {
            select('b')
            select('a')
          } else if (scenario !== 'during preparation') {
            select('b')
          }
        }
      }
      expect(
        await rig.host.send({ callerKey: 'trusted-local:restart-continuation' }, continuation)
      ).toMatchObject({ ok: true })
      await eventually(async () => {
        expect(await rig.submission(params.envelope.clientOperationId)).toMatchObject({
          dispatchState: scenario === 'repair' ? 'accepted' : 'rejected'
        })
      })
      expect(agents).toHaveLength(scenario === 'repair' ? 2 : 1)
    } finally {
      select(null)
    }
  }
)

it('retains the restart account check when a queued card gets a new submission ID', async () => {
  const select = (id: string | null) =>
    AGY_HOST_SELECTION.note({ selectedAccountId: id, accounts: [] })
  select('a')
  try {
    const chat = await openAntigravityChat(answerWithNeon, async () => ({ key: 'a', target: 'a' }))
    const initial = chat.send('First turn', NEON)
    expect(await initial.result).toMatchObject({ ok: true })
    await eventually(async () => {
      const history = await chat.rig.host.history({
        sessionId: HOST_TEST_SESSION,
        direction: 'tail'
      })
      expect(
        history.ok &&
          history.page.items.some(
            ({ body }) =>
              body.kind === 'turn' &&
              body.state === 'running' &&
              body.userItemId === agentJournalSubmissionKey(initial.id)
          )
      ).toBe(true)
    })
    const params = hostTestSendParams('Continue after restart')
    params.envelope.expectedRuntimeFence =
      chat.rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    const id = params.envelope.clientOperationId
    expect(
      await chat.rig.host.send(
        { callerKey: 'trusted-local:restart-continuation' },
        { ...params, continuation: true }
      )
    ).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
    const session = chat.rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!
    expect(session.restartSelection?.messageId).toBe(id)
    select('b')
    select('a')
    await chat.finishTurn(chat.agents[0]!, initial.id)
    await eventually(async () => {
      expect(await chat.rig.handoff(id)).toMatchObject({ dispatchState: 'rejected' })
    })
  } finally {
    select(null)
  }
})

it.each([2, 20])(
  'reads no journal state for earlier restarts once each one settled (%i restarts)',
  async (count) => {
    AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts: [] })
    try {
      const chat = await openAntigravityChat(answerWithNeon, async () => ({
        key: 'a',
        target: 'a'
      }))
      const journal = chat.rig.journal()
      const cards = vi.spyOn(journal.queuedMessages, 'get')
      const submissions = vi.spyOn(journal.reads, 'submission')
      const restarts: string[] = []
      let reads = 0
      for (let index = 0; index < count; index++) {
        const params = hostTestSendParams(`Continue after restart ${index}`)
        params.envelope.expectedRuntimeFence =
          chat.rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
        const id = params.envelope.clientOperationId
        cards.mockClear()
        submissions.mockClear()
        expect(
          await chat.rig.host.send(
            { callerKey: 'trusted-local:restart-continuation' },
            { ...params, continuation: true }
          )
        ).toMatchObject({ ok: true })
        reads += [...cards.mock.calls, ...submissions.mock.calls].filter(([messageId]) =>
          restarts.includes(messageId)
        ).length
        restarts.push(id)
        const prompt = await chat.request(chat.agents[0]!, PROMPT, index)
        chat.agents[0]!.reply(prompt, { stopReason: 'end_turn' })
        await eventually(async () => {
          expect(await chat.rig.submission(id)).toMatchObject({ dispatchState: 'accepted' })
        })
      }
      expect(reads).toBe(0)
      expect(chat.agents).toHaveLength(1)
    } finally {
      AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
    }
  }
)

it('carries the login a kept agent launched on in its launch note', () => {
  const note = acpLaunchNote(false, 'tools')
  expect(splitAccountNote(withAccountNote(note, 'a'))).toEqual({ note, key: 'a' })
  expect(splitAccountNote(withAccountNote(note, undefined))).toEqual({ note, key: undefined })
  expect(splitAccountNote(note).key).toBe('?')
})

it('never hands a restart continuation to a kept agent running on another account', async () => {
  AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts: [] })
  try {
    const { rig, agents, request } = await openAntigravityChat(answerWithNeon, async () => ({
      key: AGY_HOST_SELECTION.current() ?? '',
      target: AGY_HOST_SELECTION.current() ?? ''
    }))
    await rig.host.close(HOST_TEST_SESSION, 'evict')
    AGY_HOST_SELECTION.note({ selectedAccountId: 'b', accounts: [] })
    // The first start reattaches the agent that launched on `a` and kept running.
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
    await vi.waitFor(() => expect(agents).toHaveLength(3))
    const prompt = await request(agents[2]!, PROMPT)
    agents[2]!.reply(prompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await rig.submission(params.envelope.clientOperationId)).toMatchObject({
        dispatchState: 'accepted'
      })
    })
    expect(agents[1]!.frames.filter(({ method }) => method === PROMPT)).toHaveLength(0)
  } finally {
    vi.restoreAllMocks()
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})
