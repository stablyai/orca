import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const SESSION = 'native-omp-session'
const PROMPT = 'session/prompt'
const OLD = 'provider/old'
const NEW = 'provider/new'
const RETIRED = 'provider/retired'
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

function modelsFor(current: string, ids: readonly string[]) {
  return {
    currentModelId: current,
    availableModels: ids.map((modelId) => ({ modelId, name: modelId }))
  }
}

function promptText(frame: { params?: unknown }): string {
  const params = frame.params
  if (typeof params !== 'object' || params === null || !('prompt' in params)) {
    return ''
  }
  const prompt = params.prompt
  if (!Array.isArray(prompt)) {
    return ''
  }
  return prompt
    .flatMap((block: unknown) => {
      if (typeof block !== 'object' || block === null || !('type' in block) || !('text' in block)) {
        return []
      }
      return block.type === 'text' && typeof block.text === 'string' ? [block.text] : []
    })
    .join('')
}

function modelIdOf(frame: { params?: unknown }): string | undefined {
  const params = frame.params
  return typeof params === 'object' &&
    params !== null &&
    'modelId' in params &&
    typeof params.modelId === 'string'
    ? params.modelId
    : undefined
}

function rejectModelCommand(agent: AcpScriptedAgent, model: string): void {
  agent.notify('session/update', {
    sessionId: SESSION,
    update: {
      sessionUpdate: 'agent_message_chunk',
      messageId: `model-refused-${model}`,
      content: { type: 'text', text: `Unknown model: ${model}. Use ACP session/setModel instead.` }
    }
  })
}

async function openOmpChat(
  configure: (agent: AcpScriptedAgent, index: number) => void,
  promptHandler: (agent: AcpScriptedAgent, frame: Parameters<AcpScriptedAgent['reply']>[0]) => void
) {
  const spec = { ...acpLaunchSpecFor('omp')!, resumePreference: 'resume' as const }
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
          agentInfo: { name: 'omp', title: 'omp', version: '19.4.9' },
          agentCapabilities: { sessionCapabilities: { resume: {} } }
        })
      )
      configure(next, index)
      next.on(PROMPT, (frame) => {
        if (!promptText(frame).startsWith('/model ')) {
          promptHandler(next, frame)
          return
        }
        const model = promptText(frame).slice('/model '.length).trim()
        rejectModelCommand(next, model)
        next.reply(frame, { stopReason: 'end_turn' })
      })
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
      provider: 'omp',
      agent: 'omp',
      providerHandle: undefined,
      accountHome: { variable: 'PI_CODING_AGENT_DIR', path: join(tmpdir(), 'agent-account') }
    },
    hostDeps: { agents: registry, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agents.forEach((scripted) => scripted.close())
  })
  const taskPrompts = (target: AcpScriptedAgent) =>
    target.frames.filter(
      (frame) => frame.method === PROMPT && !promptText(frame).startsWith('/model ')
    )
  const send = (text: string, model: string) =>
    rig.send(text, undefined, {
      carried: { model },
      fence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    })
  const finishTurn = async (target: AcpScriptedAgent, messageId: string) => {
    await vi.waitFor(() =>
      expect(taskPrompts(target), JSON.stringify(target.frames)).toHaveLength(1)
    )
    const prompt = taskPrompts(target)[0]!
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
  return { rig, agents, children, send, finishTurn, taskPrompts }
}

function ompHandlers(agent: AcpScriptedAgent, fresh: boolean): void {
  const models = fresh ? modelsFor(OLD, [OLD, NEW]) : modelsFor(OLD, [OLD])
  agent.on('session/new', (frame) => agent.reply(frame, { sessionId: SESSION, models }))
  agent.on('session/resume', (frame) => agent.reply(frame, { sessionId: SESSION, models }))
  agent.on('session/set_model', (frame) => {
    const model = modelIdOf(frame)
    if (model === RETIRED || (!fresh && model === NEW)) {
      agent.fail(frame, -32603, 'Unknown model', { details: `Unknown ACP model: ${model}` })
      return
    }
    agent.reply(frame, {})
  })
}

describe('OMP stale model recovery', () => {
  it('recycles a running child once when it refuses a newly added model', async () => {
    const chat = await openOmpChat(
      (agent, index) => ompHandlers(agent, index > 0),
      () => {}
    )
    const initial = chat.send('Start on old.', OLD)
    expect(await initial.result).toMatchObject({ ok: true })
    await chat.finishTurn(chat.agents[0]!, initial.id)

    const followUp = chat.send('Use the new model.', NEW)
    expect(await followUp.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(followUp.id)).toMatchObject({
        dispatchState: 'accepted',
        options: { model: NEW }
      })
    })

    expect(chat.agents).toHaveLength(2)
    expect(chat.children[0]!.exited).toBe(true)
    expect(chat.children[1]!.exited).toBe(false)
    expect(chat.agents[0]!.frames.some((frame) => frame.method === 'session/set_model')).toBe(true)
    expect(
      chat.agents[0]!.frames.some(
        (frame) => frame.method === PROMPT && promptText(frame) === `/model ${NEW}`
      )
    ).toBe(true)
    expect(chat.taskPrompts(chat.agents[0]!)).toHaveLength(1)
    const resume = chat.agents[1]!.frames.find((frame) => frame.method === 'session/resume')
    expect(resume?.params).toMatchObject({ sessionId: SESSION })
    await vi.waitFor(() => expect(chat.taskPrompts(chat.agents[1]!)).toHaveLength(1))
    expect(chat.taskPrompts(chat.agents[1]!)[0]?.params).toMatchObject({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Use the new model.' }]
    })
    chat.agents[1]!.reply(chat.taskPrompts(chat.agents[1]!)[0]!, { stopReason: 'end_turn' })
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

  it('bounds recycle to one per session and model when a model is genuinely unknown', async () => {
    const chat = await openOmpChat(
      (agent, index) => ompHandlers(agent, index > 0),
      () => {}
    )
    const initial = chat.send('Start on old.', OLD)
    expect(await initial.result).toMatchObject({ ok: true })
    await chat.finishTurn(chat.agents[0]!, initial.id)

    const invalid = chat.send('Try retired model.', RETIRED)
    expect(await invalid.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(invalid.id)).toMatchObject({
        dispatchState: 'rejected',
        reason: `OMP couldn't use ${RETIRED}. Pick another model and send again.`
      })
    })
    expect(chat.agents).toHaveLength(2)
    expect(chat.children[0]!.exited).toBe(true)

    const again = chat.send('Try retired model again.', RETIRED)
    expect(again.id).not.toBe(invalid.id)
    expect(await again.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(again.id)).toMatchObject({
        dispatchState: 'rejected',
        reason: `OMP couldn't use ${RETIRED}. Pick another model and send again.`
      })
    })
    expect(chat.agents).toHaveLength(2)
    expect(chat.children[0]!.exited).toBe(true)
    expect(chat.children[1]!.exited).toBe(false)
    expect(chat.taskPrompts(chat.agents[0]!)).toHaveLength(1)
    expect(chat.taskPrompts(chat.agents[1]!)).toHaveLength(0)
  })
})
