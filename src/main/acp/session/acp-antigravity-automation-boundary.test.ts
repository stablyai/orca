import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionSendTurn } from '../../../shared/structured-agent-session-send-turn'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_sender', dispatchId: null, messages: [] }
}
const PROMPT = 'session/prompt'
const SESSION = 'native-session'
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

function automationBody(automationId: string, runId: string, text: string) {
  return {
    kind: 'message' as const,
    role: 'user' as const,
    origin: 'automation-run' as const,
    automationRun: {
      runId,
      automation: {
        id: automationId,
        name: `Automation ${automationId}`,
        enabled: true,
        nextRunAt: 0,
        updatedAt: 0,
        dtstart: 0,
        rrule: '',
        workspaceId: null
      },
      trigger: 'scheduled' as const,
      instructionsLength: text.length
    },
    blocks: [{ type: 'text' as const, text }]
  }
}

async function openAntigravityChat() {
  const base = acpLaunchSpecFor('antigravity')!
  const spec = {
    ...base,
    account: { ...base.account, prepare: undefined },
    resumePreference: 'resume' as const
  }
  const modeConfig = [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: 'default',
      options: [{ value: 'default', name: 'Ask' }]
    }
  ]
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (request) =>
    agent.reply(request, {
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { resume: {} } }
    })
  )
  const listedModels = {
    currentModelId: 'gemini-4-neon-high',
    availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
  }
  agent.on('session/new', (request) =>
    agent.reply(request, { sessionId: SESSION, models: listedModels, configOptions: modeConfig })
  )
  agent.on('session/resume', (request) =>
    agent.reply(request, { sessionId: SESSION, models: listedModels, configOptions: modeConfig })
  )
  agent.on('session/set_config_option', (request) =>
    agent.reply(request, { configOptions: modeConfig })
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
    readLaunch: () => launch(),
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    isWindowsProcessStartTimeAvailable: () => true,
    stopGraceMs: 4_000,
    connect: (input, connectOptions) => new FakeAcpChild(input, connectOptions, agent),
    onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'antigravity',
      agent: 'antigravity',
      providerHandle: undefined,
      accountHome: { variable: 'GEMINI_HOME', path: join(tmpdir(), '.gemini') }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agent.close()
  })
  const request = async (method: string, index = 0) => {
    const frames = () => agent.frames.filter((frame) => frame.method === method)
    await vi.waitFor(() => expect(frames(), JSON.stringify(agent.frames)).toHaveLength(index + 1), {
      timeout: 10_000
    })
    return frames()[index]!
  }
  const send = rig.send('Keep working.')
  expect(await send.result).toMatchObject({ ok: true })
  const first = await request(PROMPT)
  await eventually(async () => {
    expect(await rig.submission(send.id)).toMatchObject({ dispatchState: 'accepted' })
  })
  const say = (text: string) =>
    agent.notify('session/update', {
      sessionId: SESSION,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
    })
  const endReply = () =>
    agent.notify('session/update', {
      sessionId: SESSION,
      update: { sessionUpdate: 'usage_update', used: 1, size: 2 }
    })
  const mail = async (text: string) => {
    const result = await rig.send(text, 'queue-if-active', { internal: true, from: MAIL }).result
    if (!result.ok || !('queued' in result.value)) {
      throw new Error(`Expected a mail card: ${JSON.stringify(result)}`)
    }
    return result.value.queued.messageId
  }
  const submissions = async (draft: string) => {
    await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    const journal = rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!.journal
    return (await journal.reads.input({ kind: 'linked-to', messageId: draft })).submissions
  }
  const methods = () => agent.frames.filter((frame) => frame.method === PROMPT)
  return { rig, agent, adapter, first, request, say, endReply, mail, submissions, methods }
}

it('drains queued chat automation runs ahead of mail, attributes a solo run turn, and skips deleted waiting runs', async () => {
  const chat = await openAntigravityChat()
  chat.agent.notify('session/update', {
    sessionId: SESSION,
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: 'bg-cmd',
      kind: 'execute',
      title: 'sleep 600',
      status: 'in_progress'
    }
  })
  chat.say('Background task started.')
  chat.endReply()
  chat.say('Monitoring output.')

  const journal = chat.rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!.journal
  await journal.queuedMessages.insert({
    messageId: 'auto-card-1',
    body: automationBody('auto-deadline', 'run-1', 'Deadline check.'),
    deliveryMode: 'queue',
    unattended: true
  })
  const mailId = await chat.mail('Worker finished.')
  await chat.rig.host.wakeQueuedMessages.andDeliver(HOST_TEST_SESSION)
  expect(chat.methods()).toHaveLength(1)

  chat.endReply()
  const mailPrompt = await chat.request(PROMPT, 2)
  const auto1Prompt = chat.methods()[1]!
  expect(auto1Prompt.params).toEqual({
    sessionId: SESSION,
    prompt: [
      {
        type: 'text',
        text: '[Orca sent this automation run. No person sent a new message.]\n\nDeadline check.'
      }
    ]
  })
  expect(mailPrompt.params).toEqual({
    sessionId: SESSION,
    prompt: [{ type: 'text', text: 'Worker finished.' }]
  })

  chat.say('Handled deadline and worker.')
  chat.endReply()
  chat.agent.reply(chat.first, { stopReason: 'end_turn' })
  await vi.waitFor(() => expect(chat.adapter.queueBoundaryState(HOST_TEST_SESSION)).toBe('drain'))

  // A solo automation run draining at the boundary still opens its own attributable turn.
  const soloBody = automationBody('auto-solo', 'run-2', 'Solo reminder.')
  const soloFingerprint = agentSessionSendBodyFingerprint(HOST_TEST_SESSION, soloBody)
  await journal.queuedMessages.insert({
    messageId: 'auto-card-2',
    body: soloBody,
    deliveryMode: 'queue',
    unattended: true
  })
  await chat.rig.host.wakeQueuedMessages.andDeliver(HOST_TEST_SESSION)
  const auto2Prompt = await chat.request(PROMPT, 3)
  expect(auto2Prompt.params).toEqual({
    sessionId: SESSION,
    prompt: [
      {
        type: 'text',
        text: '[Orca sent this automation run. No person sent a new message.]\n\nSolo reminder.'
      }
    ]
  })
  chat.agent.reply(auto1Prompt, { stopReason: 'end_turn' })
  chat.agent.reply(mailPrompt, { stopReason: 'end_turn' })
  chat.say('Solo reply.')
  chat.endReply()
  chat.agent.reply(auto2Prompt, { stopReason: 'end_turn' })
  await eventually(async () => {
    expect(await chat.submissions('auto-card-1')).toMatchObject([{ dispatchState: 'accepted' }])
    expect(await chat.submissions(mailId)).toMatchObject([{ dispatchState: 'accepted' }])
    const history = await chat.rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    expect(history.ok).toBe(true)
    if (!history.ok) {
      return
    }
    expect(
      structuredAgentSessionSendTurn(history.page, {
        clientMessageId: 'auto-card-2',
        fingerprint: soloFingerprint
      })
    ).toMatchObject({ kind: 'turn', turn: { state: 'completed' } })
  })

  // A waiting automation card withdrawn before the next boundary never reaches agy acp.
  chat.say('Next active step.')
  await journal.queuedMessages.insert({
    messageId: 'auto-card-cancelled',
    body: automationBody('auto-cancelled', 'run-3', 'Stale cancelled reminder.'),
    deliveryMode: 'queue',
    unattended: true
  })
  expect(
    await chat.rig.host.withdrawQueuedAutomationRuns(HOST_TEST_SESSION, 'auto-cancelled')
  ).toEqual(['auto-card-cancelled'])
  chat.endReply()
  await chat.rig.host.wakeQueuedMessages.andDeliver(HOST_TEST_SESSION)
  expect(chat.methods()).toHaveLength(4)
  expect((await journal.queuedMessages.get('auto-card-cancelled'))?.state).toBe('withdrawn')
})
