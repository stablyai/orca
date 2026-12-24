import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DEVIN_LAUNCH_SPEC } from '../../devin/devin-acp-launch-spec'
import { sendGroupTurnInMode } from '../../bots/bot-group-follow-up-delivery'
import { runtimeBotGroups } from '../../bots/bot-group-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  HOST_TEST_SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { optionRefreshHost } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-option-refresh.test-fixture'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { projectStructuredAgentSessionMessages } from '../../../shared/agent-session/view/structured-agent-session-message-projection'
import { botGroupCompletedText, indexBotGroupJournal } from '../../../shared/bots/bot-group'
import { nativeChatRowsInDrawOrder } from '../../../shared/native-chat/transcript/turns/native-chat-turn-grouping'
import { nativeChatTurnMembership } from '../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const PROMPT = 'session/prompt'
const CANCEL = 'session/cancel'
const PROVIDER_SESSION = 'devin-session-1'
const MID_TURN_PROMPTS_META = { 'cognition.ai/midTurnPrompts': true }

const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0).toReversed()) {
    await dispose()
  }
})

async function openDevinChat(
  options: {
    capabilitiesMeta?: Record<string, unknown>
    sessionId?: string
  } = {}
) {
  const sessionId = options.sessionId ?? HOST_TEST_SESSION
  const folder = await mkdtemp(join(tmpdir(), 'orca-devin-steering-'))
  const modeOptions = [
    { value: 'ask', name: 'Ask' },
    { value: 'accept-edits', name: 'Accept Edits' },
    { value: 'smart', name: 'Smart' },
    { value: 'bypass', name: 'Bypass' }
  ]
  const modeConfig = (currentValue: string) => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue,
      options: modeOptions
    }
  ]
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (request) =>
    agent.reply(request, {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        ...(options.capabilitiesMeta ? { _meta: options.capabilitiesMeta } : {})
      }
    })
  )
  agent.on('session/new', (request) =>
    agent.reply(request, {
      sessionId: PROVIDER_SESSION,
      models: {
        currentModelId: 'swe-2-1-medium',
        availableModels: [{ modelId: 'swe-2-1-medium', name: 'SWE-2.1 Medium' }]
      },
      configOptions: modeConfig('ask')
    })
  )
  agent.on('session/set_config_option', (request) => {
    const value =
      typeof request.params === 'object' &&
      request.params !== null &&
      'value' in request.params &&
      typeof request.params.value === 'string'
        ? request.params.value
        : 'ask'
    agent.reply(request, { configOptions: modeConfig(value) })
  })

  const launch = async () => ({
    spec: DEVIN_LAUNCH_SPEC,
    command: DEVIN_LAUNCH_SPEC.command,
    prefixArgs: [],
    args: DEVIN_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] }),
    cwd: folder,
    env: {},
    envToDelete: [],
    fullAccess: false,
    resume: null
  })
  let host: StructuredAgentSessionHost | undefined
  const adapter = new AcpStructuredSessionAdapter({
    spec: DEVIN_LAUNCH_SPEC,
    resolveLaunch: launch,
    readLaunch: () => launch(),
    dataDirectory: folder,
    readProcessStartTime: async () => 1,
    connect: (input, connectOptions) => new FakeAcpChild(input, connectOptions, agent),
    onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(DEVIN_LAUNCH_SPEC), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const accountVariable = process.platform === 'win32' ? 'APPDATA' : 'XDG_DATA_HOME'
  const rig = await createQueuedMessageTestRig({
    sessionId,
    attach: {
      provider: 'devin',
      agent: 'devin',
      providerHandle: undefined,
      accountHome: { variable: accountVariable, path: join(folder, 'account') }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agent.close()
    await rm(folder, { recursive: true, force: true })
  })

  const request = async (method: string, index = 0) => {
    const frames = () => agent.frames.filter((frame) => frame.method === method)
    await vi.waitFor(() => expect(frames(), JSON.stringify(agent.frames)).toHaveLength(index + 1))
    return frames()[index]!
  }
  const say = (text: string) =>
    agent.notify('session/update', {
      sessionId: PROVIDER_SESSION,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
    })
  const endStep = () =>
    agent.notify('session/update', {
      sessionId: PROVIDER_SESSION,
      update: { sessionUpdate: 'usage_update', used: 100, size: 200_000 }
    })
  const methods = () =>
    agent.frames
      .map(({ method }) => method)
      .filter((method) => method === PROMPT || method === CANCEL)
  const readSteering = async () => (await rig.host.readOptions(sessionId)).steering
  const drawn = async () => {
    const history = await rig.host.history({ sessionId, direction: 'tail' })
    if (!history.ok) {
      throw new Error('history read failed')
    }
    const { items, submissions } = history.page
    const messages = projectStructuredAgentSessionMessages(items, [], submissions).filter(
      ({ role }) => role === 'user' || role === 'assistant'
    )
    const { drawOrder } = nativeChatTurnMembership(messages, { items, submissions })
    return nativeChatRowsInDrawOrder(messages, drawOrder)
      .map(({ blocks }) =>
        blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')
      )
      .filter((text) => text !== '')
  }

  return { folder, sessionId, rig, agent, request, say, endStep, methods, readSteering, drawn }
}

function createDevinBotRoom(folder: string, sessionId: string) {
  const db = new OrchestrationDb(join(folder, 'orchestration.db'))
  disposals.push(async () => {
    db.close()
  })
  const runtime = {
    getOrchestrationDb: () => db,
    bots: {
      enabled: () => true,
      assertEnabled: () => {},
      list: () => [{ id: 'bot-devin', name: 'Devin', avatar: null, agent: 'devin' }]
    },
    requireStore: () => ({ getSettings: () => ({ botFollowUps: 'steer' as const }) }),
    notifyBotGroupsChanged: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: group follow-up delivery reads only these runtime ports
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  groups.store.put({
    id: 'room-1',
    name: 'Engineering',
    hostId: 'local',
    revision: 1,
    folder,
    folderWorkspaceId: 'folder:eng',
    createdAt: 0,
    members: [{ botId: 'bot-devin', sessionId }],
    replyMode: { kind: 'all' }
  })
  const post = (id: string, operationId: string, text: string, createdAt: number) =>
    groups.store.append({
      id,
      groupId: 'room-1',
      author: { kind: 'owner' },
      text,
      createdAt,
      turns: [
        {
          botId: 'bot-devin',
          botName: 'Devin',
          avatar: null,
          agent: 'devin',
          sessionId,
          operationId
        }
      ]
    })
  return { groups, post }
}

it('promotes live steering on cognition.ai/midTurnPrompts and steers active Devin native chat turns without cancelling', async () => {
  const resting = optionRefreshHost({
    provider: 'devin',
    options: {},
    definition: acpStructuredAgentDefinition(DEVIN_LAUNCH_SPEC)
  })
  expect((await resting.read()).steering).toBe('queue')

  const chat = await openDevinChat({ capabilitiesMeta: MID_TURN_PROMPTS_META })
  const firstSend = chat.rig.send('Write a release summary.', undefined, {
    sessionId: chat.sessionId
  })
  expect(await firstSend.result).toMatchObject({ ok: true })
  const firstPrompt = await chat.request(PROMPT, 0)
  await eventually(async () => {
    expect(await chat.rig.submission(firstSend.id, chat.sessionId)).toMatchObject({
      dispatchState: 'accepted'
    })
    expect(await chat.readSteering()).toBe('inject')
  })

  chat.say('Drafting the overview.')
  const steerSend = chat.rig.send('Keep it to bullet points.', undefined, {
    sessionId: chat.sessionId
  })
  expect(await steerSend.result).toMatchObject({ ok: true })
  const steerPrompt = await chat.request(PROMPT, 1)
  expect(steerPrompt.params).toEqual({
    sessionId: PROVIDER_SESSION,
    prompt: [{ type: 'text', text: 'Keep it to bullet points.' }]
  })
  expect(chat.methods()).toEqual([PROMPT, PROMPT])

  // Devin finishes the step in flight, reads the mid-turn prompt at its next step, and answers both at turn end.
  chat.endStep()
  chat.say('- Item one\n- Item two')
  await vi.waitFor(async () =>
    expect(await chat.drawn()).toEqual([
      'Write a release summary.',
      'Drafting the overview.',
      'Keep it to bullet points.',
      '- Item one\n- Item two'
    ])
  )
  chat.agent.reply(firstPrompt, { stopReason: 'end_turn' })
  chat.agent.reply(steerPrompt, { stopReason: 'end_turn' })
  await eventually(async () => {
    expect(chat.rig.host.readStatusSummary(chat.sessionId)?.status).toBe('idle')
  })
  expect(chat.methods()).toEqual([PROMPT, PROMPT])
})

it('steers an owner follow-up into a busy Devin bot group turn when botFollowUps is steer', async () => {
  const sessionId = 'bot-group-member-devin'
  const chat = await openDevinChat({ capabilitiesMeta: MID_TURN_PROMPTS_META, sessionId })
  const { groups, post } = createDevinBotRoom(chat.folder, sessionId)

  const op1 = hostTestOperationId()
  const post1 = post('post-1', op1, 'Ship the release', 1)
  const sent1 = await sendGroupTurnInMode(groups, post1, undefined, {
    kind: 'structured-session',
    host: chat.rig.host,
    sessionId,
    callerKey: 'bot-group:room-1',
    turn: {
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: post1.text }] },
      operationId: op1,
      expectedRuntimeFence: 1,
      personsMessage: true
    }
  })
  expect(sent1.kind).toBe('sent')
  const firstPrompt = await chat.request(PROMPT, 0)
  chat.say('Checking build.')
  chat.endStep()
  await chat.rig.host.flushStreamedEvents(sessionId)

  const op2 = hostTestOperationId()
  const post2 = post('post-2', op2, '@Devin include the changelog', 2)
  const sent2 = await sendGroupTurnInMode(groups, post2, undefined, {
    kind: 'structured-session',
    host: chat.rig.host,
    sessionId,
    callerKey: 'bot-group:room-1',
    turn: {
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: post2.text }] },
      operationId: op2,
      expectedRuntimeFence: 1,
      personsMessage: true
    }
  })
  expect(sent2.kind).toBe('queued')
  // Delivered mid-turn via a second session/prompt while firstPrompt is still unanswered.
  const secondPrompt = await chat.request(PROMPT, 1)
  expect(secondPrompt.params).toEqual({
    sessionId: PROVIDER_SESSION,
    prompt: [{ type: 'text', text: '@Devin include the changelog' }]
  })
  expect(chat.methods()).toEqual([PROMPT, PROMPT])

  chat.say('Included the changelog.')
  chat.agent.reply(firstPrompt, { stopReason: 'end_turn' })
  chat.agent.reply(secondPrompt, { stopReason: 'end_turn' })

  const reads = await chat.rig.host.journalReads(sessionId)
  await eventually(async () => {
    const { snapshot } = await reads.operationWindow({
      operationIds: [op1, op2],
      throughAnchoredTurns: true,
      anchorsOnly: true,
      withoutToolOutput: true
    })
    const read = indexBotGroupJournal(snapshot)
    expect([op1, op2].map((op) => botGroupCompletedText(read(op)))).toEqual([
      'Checking build.',
      'Included the changelog.'
    ])
  })
})

it('gates steering on cognition.ai/midTurnPrompts === true so older Devin CLIs keep queueing until turn end', async () => {
  for (const capabilitiesMeta of [undefined, { 'cognition.ai/midTurnPrompts': false }] as const) {
    const sessionId = capabilitiesMeta
      ? 'bot-group-member-devin-false'
      : 'bot-group-member-devin-old'
    const chat = await openDevinChat({ capabilitiesMeta, sessionId })
    const { groups, post } = createDevinBotRoom(chat.folder, sessionId)

    const op1 = hostTestOperationId()
    const post1 = post('post-1', op1, 'Ship the release', 1)
    const sent1 = await sendGroupTurnInMode(groups, post1, undefined, {
      kind: 'structured-session',
      host: chat.rig.host,
      sessionId,
      callerKey: 'bot-group:room-1',
      turn: {
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: post1.text }] },
        operationId: op1,
        expectedRuntimeFence: 1,
        personsMessage: true
      }
    })
    expect(sent1.kind).toBe('sent')
    const firstPrompt = await chat.request(PROMPT, 0)
    expect(await chat.readSteering()).toBe('queue')

    const op2 = hostTestOperationId()
    const post2 = post('post-2', op2, '@Devin include the changelog', 2)
    const sent2 = await sendGroupTurnInMode(groups, post2, undefined, {
      kind: 'structured-session',
      host: chat.rig.host,
      sessionId,
      callerKey: 'bot-group:room-1',
      turn: {
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: post2.text }] },
        operationId: op2,
        expectedRuntimeFence: 1,
        personsMessage: true
      }
    })
    expect(sent2.kind).toBe('queued')
    await chat.rig.host.wakeQueuedMessages.andDeliver(sessionId)
    expect(chat.methods()).toEqual([PROMPT])

    chat.say('Release shipped.')
    chat.agent.reply(firstPrompt, { stopReason: 'end_turn' })

    const secondPrompt = await chat.request(PROMPT, 1)
    expect(secondPrompt.params).toEqual({
      sessionId: PROVIDER_SESSION,
      prompt: [{ type: 'text', text: '@Devin include the changelog' }]
    })
    chat.say('Changelog included.')
    chat.agent.reply(secondPrompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(chat.rig.host.readStatusSummary(sessionId)?.status).toBe('idle')
    })
    expect(chat.methods()).toEqual([PROMPT, PROMPT])
  }

  const upgraded = await openDevinChat({
    capabilitiesMeta: MID_TURN_PROMPTS_META,
    sessionId: 'devin-upgraded'
  })
  expect(
    await upgraded.rig.send('Start turn.', undefined, { sessionId: upgraded.sessionId }).result
  ).toMatchObject({ ok: true })
  await upgraded.request(PROMPT, 0)
  await eventually(async () => {
    expect(await upgraded.readSteering()).toBe('inject')
  })
})

it.each(['refusal', 'original failure'])(
  'keeps the original prompt authoritative until the next step on %s',
  async (scenario) => {
    const chat = await openDevinChat({ capabilitiesMeta: MID_TURN_PROMPTS_META })
    const send = (text: string) => chat.rig.send(text, undefined, { sessionId: chat.sessionId })
    const original = send('Write a summary.')
    expect(await original.result).toMatchObject({ ok: true })
    const first = await chat.request(PROMPT)
    chat.say('Part one.')
    chat.endStep()
    const followUp = send('Make it shorter.')
    expect(await followUp.result).toMatchObject({ ok: true })
    const second = await chat.request(PROMPT, 1)

    if (scenario === 'refusal') {
      chat.agent.fail(second, -32602, 'Follow-up refused')
      chat.say(' Part two.')
      chat.agent.reply(first, { stopReason: 'end_turn' })
    } else {
      chat.agent.fail(first, -32603, 'Original prompt failed')
      chat.say('Short summary.')
      chat.agent.reply(second, { stopReason: 'end_turn' })
    }
    await eventually(async () => {
      expect(chat.rig.host.readStatusSummary(chat.sessionId)?.status).toBe('idle')
      const history = await chat.rig.host.history({ sessionId: chat.sessionId, direction: 'tail' })
      if (!history.ok) {
        throw new Error('history read failed')
      }
      const { items, submissions } = history.page
      const outcomes = items.flatMap(({ body }) => (body.kind === 'turn' ? [body.outcome] : []))
      if (scenario === 'refusal') {
        expect(submissions.map((s) => s.dispatchState)).toEqual(['accepted', 'rejected'])
        expect(outcomes).toEqual(['success'])
        expect(await chat.drawn()).toContain('Part one. Part two.')
      } else {
        expect(outcomes).toEqual(['failure', 'success'])
      }
    })

    expect(await send('Continue.').result).toMatchObject({ ok: true })
    chat.agent.reply(await chat.request(PROMPT, 2), { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(chat.rig.host.readStatusSummary(chat.sessionId)?.status).toBe('idle')
    })
    expect(chat.methods()).toEqual([PROMPT, PROMPT, PROMPT])
  }
)
