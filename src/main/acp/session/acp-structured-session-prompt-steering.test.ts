import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { projectStructuredAgentSessionMessages } from '../../../shared/agent-session/view/structured-agent-session-message-projection'
import { botGroupCompletedText, indexBotGroupJournal } from '../../../shared/bots/bot-group'
import { nativeChatRowsInDrawOrder } from '../../../shared/native-chat/transcript/turns/native-chat-turn-grouping'
import { nativeChatTurnMembership } from '../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'
import { ACP_QUEUE_BOUNDARY_SETTLE_MS } from '../turns/acp-queue-boundary'

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_sender', dispatchId: null, messages: [] }
}
const PROMPT = 'session/prompt'
const CANCEL = 'session/cancel'
const SESSION = 'native-session'
const MAIL_TEXT = 'Follow the coordinator instructions.'
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

async function openAntigravityChat(options: { stopGraceMs?: number } = {}) {
  const base = acpLaunchSpecFor('antigravity')!
  const spec = {
    ...base,
    account: { ...base.account, prepare: undefined },
    resumePreference: 'resume' as const
  }
  const modeOptions = [
    { value: 'default', name: 'Ask' },
    { value: 'accept-edits', name: 'Accept Edits' }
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
      agentCapabilities: { sessionCapabilities: { resume: {} } }
    })
  )
  const listedModels = {
    currentModelId: 'gemini-4-neon-high',
    availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
  }
  agent.on('session/new', (request) =>
    agent.reply(request, {
      sessionId: SESSION,
      models: listedModels,
      configOptions: modeConfig('default')
    })
  )
  agent.on('session/resume', (request) =>
    agent.reply(request, {
      sessionId: SESSION,
      models: listedModels,
      configOptions: modeConfig('default')
    })
  )
  agent.on('session/set_config_option', (request) => {
    const value =
      typeof request.params === 'object' &&
      request.params !== null &&
      'value' in request.params &&
      typeof request.params.value === 'string'
        ? request.params.value
        : 'default'
    agent.reply(request, { configOptions: modeConfig(value) })
  })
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
    stopGraceMs: options.stopGraceMs ?? 4_000,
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
      accountHome: { variable: 'GEMINI_HOME', path: join(tmpdir(), 'agent-account') }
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
    await vi.waitFor(() => expect(frames(), JSON.stringify(agent.frames)).toHaveLength(index + 1))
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
  const toolCall = async (toolCallId: string) => {
    agent.notify('session/update', {
      sessionId: SESSION,
      update: { sessionUpdate: 'tool_call', toolCallId, title: 'Run ls', status: 'pending' }
    })
    await vi.waitFor(async () => {
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history.ok && history.page.items.some(({ body }) => body.kind === 'tool-call')).toBe(
        true
      )
    })
  }
  const endReply = () =>
    agent.notify('session/update', {
      sessionId: SESSION,
      update: { sessionUpdate: 'usage_update', used: 1, size: 2 }
    })
  const finish = async (stopReason: 'end_turn' | 'cancelled' = 'end_turn') => {
    agent.reply(first, { stopReason })
    say('The reply in flight.')
    endReply()
    say('The next reply.')
    await eventually(async () => {
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({
              body: expect.objectContaining({
                kind: 'turn',
                userItemId: agentJournalSubmissionKey(send.id),
                state: stopReason === 'end_turn' ? 'completed' : 'interrupted'
              })
            })
          ])
        }
      })
    })
  }
  const mail = async (text = MAIL_TEXT) => {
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
  const methods = () =>
    agent.frames
      .map(({ method }) => method)
      .filter((method) => method === PROMPT || method === CANCEL)
  const ask = (id: number) =>
    agent.request(id, 'session/request_permission', {
      sessionId: SESSION,
      toolCall: { toolCallId: `call-${id}`, title: 'Run ls' },
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
      ]
    })
  const askQuestion = (id: number | string, extra: Record<string, unknown> = {}) =>
    agent.request(id, 'elicitation/create', {
      sessionId: SESSION,
      mode: 'form',
      message: 'The agent has a question.',
      requestedSchema: {
        type: 'object',
        properties: {
          color: {
            type: 'string',
            title: 'Color',
            oneOf: [
              { const: 'blue', title: 'Blue' },
              { const: 'green', title: 'Green' }
            ]
          }
        },
        required: ['color']
      },
      ...extra
    })
  const pendingCard = (kind: 'approval' | 'question' = 'approval') =>
    vi.waitFor(async () => {
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      const card = history.ok
        ? history.page.items.find(
            ({ body }) => body.kind === kind && body.resolution.state === 'pending'
          )
        : undefined
      expect(card).toBeDefined()
      return card!
    })
  const answerCard = async (kind: 'approval' | 'question' = 'approval') => {
    const { itemId, revision } = await pendingCard(kind)
    const optionId = kind === 'question' ? 'o1' : 'allow'
    const fields = { itemId, expectedRevision: revision, optionId }
    const answer = await rig.host.respondToPrompt(QUEUED_RIG_CALLER, {
      envelope: rig.envelope(fields, `agentSession.respondTo:${kind}`, hostTestOperationId()),
      kind,
      ...fields
    })
    expect(answer).toMatchObject({ ok: true })
  }
  /** The chat's text as a client draws it from the saved journal, with unread steers marked and
   *  steers a Stop cut off. Rows with no text, such as a tool call's, are left out. */
  const drawn = async () => {
    const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    if (!history.ok) {
      throw new Error('history read failed')
    }
    const { items, submissions } = history.page
    const messages = projectStructuredAgentSessionMessages(items, [], submissions).filter(
      ({ role }) => role === 'user' || role === 'assistant'
    )
    const { drawOrder } = nativeChatTurnMembership(messages, { items, submissions })
    return nativeChatRowsInDrawOrder(messages, drawOrder)
      .map(
        ({ blocks, unreadSteer, notAnswered }) =>
          blocks.map((block) => (block.type === 'text' ? block.text : '')).join('') +
          (unreadSteer ? ' (unread)' : '') +
          (notAnswered ? ` (not answered: ${notAnswered})` : '')
      )
      .filter((text) => text !== '')
  }
  return {
    rig,
    agent,
    adapter,
    first,
    firstSend: send.id,
    request,
    say,
    toolCall,
    endReply,
    finish,
    mail,
    submissions,
    methods,
    drawn,
    ask,
    askQuestion,
    pendingCard,
    answerCard
  }
}

describe('ACP Stop with a card open', () => {
  it('records that the turn ended for a card its Stop withdrew', async () => {
    const chat = await openAntigravityChat()
    const asked = chat.ask(1)
    const { itemId } = await chat.pendingCard()
    const stop = chat.rig.stop()
    expect(await asked).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } })
    await chat.request(CANCEL)
    chat.agent.reply(chat.first, { stopReason: 'cancelled' })
    expect(await stop).toMatchObject({ ok: true })
    const history = await chat.rig.host.history({
      sessionId: HOST_TEST_SESSION,
      direction: 'tail'
    })
    const card = history.ok ? history.page.items.find((item) => item.itemId === itemId) : null
    expect(card?.body).toMatchObject({
      resolution: { state: 'cancelled', resolvedBy: null, cancelCause: 'turnEnded' }
    })
  })
})

describe('ACP concurrent session/prompt steering', () => {
  it('draws messages sent mid-reply where the agent reads them, in the order sent', async () => {
    const chat = await openAntigravityChat()
    await chat.rig.send('Second.').result
    const second = await chat.request(PROMPT, 1)
    chat.agent.reply(chat.first, { stopReason: 'end_turn' })
    // Sent at once; the agent answers the earlier one and reads both at its next step.
    await chat.rig.send('Third.').result
    const third = await chat.request(PROMPT, 2)
    chat.agent.reply(second, { stopReason: 'end_turn' })
    chat.say('First reply.')
    chat.endReply()
    const waiting = ['Keep working.', 'Second. (unread)', 'Third. (unread)', 'First reply.']
    await vi.waitFor(async () => expect(await chat.drawn()).toEqual(waiting))

    chat.say('One reply to both.')
    const read = ['Keep working.', 'First reply.', 'Second.', 'Third.', 'One reply to both.']
    await vi.waitFor(async () => expect(await chat.drawn()).toEqual(read))

    chat.endReply()
    chat.agent.reply(third, { stopReason: 'end_turn' })
    await vi.waitFor(async () => expect(await chat.drawn()).toEqual(read))
  })

  it('keeps every waiting message where sent when stopped, saved as not answered', async () => {
    const chat = await openAntigravityChat()
    const sent = chat.rig.send('Second.')
    await sent.result
    const second = await chat.request(PROMPT, 1)
    chat.agent.reply(chat.first, { stopReason: 'end_turn' })
    await chat.rig.send('Third.').result
    const third = await chat.request(PROMPT, 2)
    chat.agent.reply(second, { stopReason: 'end_turn' })
    chat.say('First reply.')
    await vi.waitFor(async () =>
      expect(await chat.drawn()).toEqual([
        'Keep working.',
        'Second. (unread)',
        'Third. (unread)',
        'First reply.'
      ])
    )

    const stop = chat.rig.stop()
    await chat.request(CANCEL)
    chat.agent.reply(third, { stopReason: 'cancelled' })
    expect(await stop).toMatchObject({ ok: true })
    await vi.waitFor(async () =>
      expect(await chat.drawn()).toEqual([
        'Keep working.',
        'Second. (not answered: stop)',
        'Third. (not answered: stop)',
        'First reply.'
      ])
    )
    // The marker rides the acceptance the host saved. A send while the agent replies is held as a
    // card and handed over under a new submission id, linked to the draft it was sent as.
    expect(await chat.submissions(sent.id)).toMatchObject([
      { dispatchState: 'accepted', notAnswered: 'stop' }
    ])
  })

  it('reads a waiting message at a permission card for a tool call not shown before', async () => {
    const chat = await openAntigravityChat()
    await chat.rig.send('Second.').result
    const second = await chat.request(PROMPT, 1)
    chat.agent.reply(chat.first, { stopReason: 'end_turn' })
    chat.say('First reply.')
    chat.endReply()
    await vi.waitFor(async () =>
      expect(await chat.drawn()).toEqual(['Keep working.', 'Second. (unread)', 'First reply.'])
    )

    // The card shows the agent's next step, which reads the message.
    const answered = chat.ask(1)
    await chat.answerCard()
    expect(await answered).toMatchObject({ result: { outcome: { optionId: 'allow' } } })
    const read = ['Keep working.', 'First reply.', 'Second.']
    await vi.waitFor(async () => expect(await chat.drawn()).toEqual(read))
    chat.agent.reply(second, { stopReason: 'end_turn' })
    await vi.waitFor(async () => expect(await chat.drawn()).toEqual(read))
  })

  it('reads a waiting message at a question card', async () => {
    const chat = await openAntigravityChat()
    await chat.rig.send('Second.').result
    const second = await chat.request(PROMPT, 1)
    chat.agent.reply(chat.first, { stopReason: 'end_turn' })
    chat.say('First reply.')
    chat.endReply()
    await vi.waitFor(async () =>
      expect(await chat.drawn()).toEqual(['Keep working.', 'Second. (unread)', 'First reply.'])
    )

    const answered = chat.askQuestion(1)
    await chat.answerCard('question')
    expect(await answered).toMatchObject({
      result: { action: 'accept', content: { color: 'blue' } }
    })
    const read = ['Keep working.', 'First reply.', 'Second.']
    await vi.waitFor(async () => expect(await chat.drawn()).toEqual(read))
    chat.agent.reply(second, { stopReason: 'end_turn' })
    await vi.waitFor(async () => expect(await chat.drawn()).toEqual(read))
  })

  it('keeps a message unread while a card for a tool call shown before it waits, until stopped', async () => {
    const chat = await openAntigravityChat()
    await chat.toolCall('call-1')
    await chat.rig.send('Second.').result
    const second = await chat.request(PROMPT, 1)
    chat.agent.reply(chat.first, { stopReason: 'end_turn' })

    // The card is for a call the agent showed before the message, so it is no new step.
    const stopped = chat.ask(1)
    await chat.pendingCard()
    expect(await chat.drawn()).toEqual(['Keep working.', 'Second. (unread)'])
    const stop = chat.rig.stop()
    expect(await stopped).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } })
    await chat.request(CANCEL)
    chat.agent.reply(second, { stopReason: 'cancelled' })
    expect(await stop).toMatchObject({ ok: true })
    await vi.waitFor(async () =>
      expect(await chat.drawn()).toEqual(['Keep working.', 'Second. (not answered: stop)'])
    )
  })

  it('keeps the turn open and mid-turn mail unread when elicitation/create names an already-shown ask_question call', async () => {
    const chat = await openAntigravityChat()
    await chat.toolCall('call-ask-1')
    const mailId = await chat.mail()
    const steer = await chat.request(PROMPT, 1)
    chat.agent.reply(chat.first, { stopReason: 'end_turn' })

    // agy 1.5.30 attaches the ask_question toolCallId to elicitation/create; the call is already pending in turn 1.
    const answered = chat.askQuestion('1', { toolCallId: 'call-ask-1' })
    const card = await chat.pendingCard('question')
    expect(await chat.drawn()).toEqual(['Keep working.', `${MAIL_TEXT} (unread)`])
    const history = await chat.rig.host.history({
      sessionId: HOST_TEST_SESSION,
      direction: 'tail'
    })
    const cardTurnId = card.turnScope?.kind === 'turn' ? card.turnScope.turnItemId : undefined
    const turn1 = history.ok
      ? history.page.items.find((item) => item.body.kind === 'turn' && item.itemId === cardTurnId)
      : undefined
    expect(turn1?.body).toMatchObject({ kind: 'turn', state: 'running' })

    await chat.answerCard('question')
    expect(await answered).toMatchObject({
      result: { action: 'accept', content: { color: 'blue' } }
    })
    chat.endReply()
    chat.say('Follow-up handled.')
    chat.endReply()
    chat.agent.reply(steer, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.submissions(mailId)).toMatchObject([{ dispatchState: 'accepted' }])
    })
  })

  it('injects Antigravity orchestration mail via concurrent session/prompt without cancel, a second mail at once', async () => {
    const chat = await openAntigravityChat()
    const firstMail = await chat.mail()
    const steer1 = await chat.request(PROMPT, 1)
    expect(steer1.params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: MAIL_TEXT }]
    })

    // The agent reads every waiting message together, so a second mail goes out at once.
    const secondMailText = 'Follow-up coordinator instructions.'
    const secondMail = await chat.mail(secondMailText)
    const steer2 = await chat.request(PROMPT, 2)
    expect(steer2.params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: secondMailText }]
    })
    expect(chat.methods()).toEqual([PROMPT, PROMPT, PROMPT])

    await chat.finish()
    chat.agent.reply(steer1, { stopReason: 'end_turn' })
    chat.agent.reply(steer2, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.submissions(firstMail)).toMatchObject([{ dispatchState: 'accepted' }])
      expect(await chat.submissions(secondMail)).toMatchObject([{ dispatchState: 'accepted' }])
    })
    expect(chat.methods()).toEqual([PROMPT, PROMPT, PROMPT])
  })

  it('steers a queued Antigravity user message via concurrent session/prompt without cancel', async () => {
    const chat = await openAntigravityChat()
    const queued = await chat.rig.send('Switch to step 2.', 'queue-if-active').result
    if (!queued.ok || !('queued' in queued.value)) {
      throw new Error(`Expected queued user message: ${JSON.stringify(queued)}`)
    }
    const messageId = queued.value.queued.messageId
    expect(chat.methods()).toEqual([PROMPT])

    expect(await chat.rig.sendNow(messageId)).toMatchObject({ ok: true })
    const steer = await chat.request(PROMPT, 1)
    expect(steer.params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Switch to step 2.' }]
    })
    expect(chat.methods()).toEqual([PROMPT, PROMPT])

    await chat.finish()
    chat.agent.reply(steer, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.submissions(messageId)).toMatchObject([{ dispatchState: 'accepted' }])
    })
    expect(chat.methods()).toEqual([PROMPT, PROMPT])
  })

  it('drains queued follow-ups at the model-step boundary while background work keeps the prompt open, keeping later mail behind them in order', async () => {
    const chat = await openAntigravityChat()
    // Launch a background command in step 1 and close step 1, then begin step 2 while bg-cmd stays live.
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
    chat.say('Started the background build.')
    chat.endReply()
    chat.say('Checking initial output while it runs.')

    // Mid-step (before usage_update), queue a user message and then send inbound worker mail:
    // the older user message stays waiting for the step end, and newer mail waits behind it.
    const earlyQueued = await chat.rig.send('Check the logs next.', 'queue-if-active').result
    if (!earlyQueued.ok || !('queued' in earlyQueued.value)) {
      throw new Error(`Expected queued user message: ${JSON.stringify(earlyQueued)}`)
    }
    const earlyId = earlyQueued.value.queued.messageId
    const mail1Id = await chat.mail('Worker 1 finished.')
    await chat.rig.host.wakeQueuedMessages.andDeliver(HOST_TEST_SESSION)
    expect(chat.methods()).toEqual([PROMPT])

    // Model step closes on usage_update; mail arriving inside the settle window stays behind earlyUser.
    chat.endReply()
    const mail2Id = await chat.mail('Worker 2 finished.')

    // Once the settle window confirms background-wait, earlyUser drains first, followed by mail1 and mail2.
    const mail2Prompt = await chat.request(PROMPT, 3)
    const firstBatch = chat.agent.frames.filter(({ method }) => method === PROMPT)
    const drained = firstBatch[1]!
    const mail1Prompt = firstBatch[2]!
    expect(drained.params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Check the logs next.' }]
    })
    expect(mail1Prompt.params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Worker 1 finished.' }]
    })
    expect(mail2Prompt.params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Worker 2 finished.' }]
    })

    // agy replies to the batch and resolves prompt 1 after usage_update (reverse order):
    // promote() must still re-arm the model-step queue boundary.
    chat.say('Checked the logs and both workers.')
    chat.endReply()
    chat.agent.reply(chat.first, { stopReason: 'end_turn' })
    await vi.waitFor(() => expect(chat.adapter.queueBoundaryState(HOST_TEST_SESSION)).toBe('drain'))

    // Queue [user2, user3, mail3] at the settled boundary: user2 drains first, and while user2's
    // step is in flight, mail3 must NOT overtake user3.
    const user2 = await chat.rig.send('Summarize status.', 'queue-if-active').result
    if (!user2.ok || !('queued' in user2.value)) {
      throw new Error(`Expected queued user message: ${JSON.stringify(user2)}`)
    }
    const user2Id = user2.value.queued.messageId
    const user3 = await chat.rig.send('Then list next steps.', 'queue-if-active').result
    if (!user3.ok || !('queued' in user3.value)) {
      throw new Error(`Expected queued user message: ${JSON.stringify(user3)}`)
    }
    const user3Id = user3.value.queued.messageId
    const mail3Id = await chat.mail('Worker 3 finished.')

    const user2Prompt = await chat.request(PROMPT, 4)
    expect(user2Prompt.params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Summarize status.' }]
    })
    await chat.rig.host.wakeQueuedMessages.andDeliver(HOST_TEST_SESSION)
    expect(chat.agent.frames.filter(({ method }) => method === PROMPT)).toHaveLength(5)

    // After user2's step closes and settles, user3 drains second and mail3 follows third.
    chat.agent.reply(drained, { stopReason: 'end_turn' })
    chat.agent.reply(mail1Prompt, { stopReason: 'end_turn' })
    chat.agent.reply(mail2Prompt, { stopReason: 'end_turn' })
    chat.say('Status summarized.')
    chat.endReply()
    const mail3Prompt = await chat.request(PROMPT, 6)
    const allPrompts = chat.agent.frames.filter(({ method }) => method === PROMPT)
    const user3Prompt = allPrompts[5]!
    expect(user3Prompt.params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Then list next steps.' }]
    })
    expect(mail3Prompt.params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Worker 3 finished.' }]
    })

    chat.agent.reply(user2Prompt, { stopReason: 'end_turn' })
    chat.say('Next steps plus worker 3.')
    chat.endReply()
    chat.agent.reply(user3Prompt, { stopReason: 'end_turn' })
    chat.agent.reply(mail3Prompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.submissions(earlyId)).toMatchObject([{ dispatchState: 'accepted' }])
      expect(await chat.submissions(mail1Id)).toMatchObject([{ dispatchState: 'accepted' }])
      expect(await chat.submissions(mail2Id)).toMatchObject([{ dispatchState: 'accepted' }])
      expect(await chat.submissions(user2Id)).toMatchObject([{ dispatchState: 'accepted' }])
      expect(await chat.submissions(user3Id)).toMatchObject([{ dispatchState: 'accepted' }])
      expect(await chat.submissions(mail3Id)).toMatchObject([{ dispatchState: 'accepted' }])
    })
    expect(chat.methods()).toEqual([PROMPT, PROMPT, PROMPT, PROMPT, PROMPT, PROMPT, PROMPT])
  })

  it('keeps a queued follow-up waiting during pre-tool narration even while a background command is running', async () => {
    const chat = await openAntigravityChat()
    // Launch a background command so background work IS running during turn 1.
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'bg-server',
        kind: 'execute',
        title: 'npm run dev',
        status: 'in_progress'
      }
    })
    chat.say('Server started, now checking health.')
    const queued = await chat.rig.send('Wait until health check finishes.', 'queue-if-active')
      .result
    if (!queued.ok || !('queued' in queued.value)) {
      throw new Error(`Expected queued user message: ${JSON.stringify(queued)}`)
    }
    const queuedId = queued.value.queued.messageId

    // Pre-tool narration ends on usage_update and immediately issues a foreground tool_call:
    // the settle window cancels on tool_call, so the queued message does NOT interrupt pre-tool narration.
    chat.endReply()
    await chat.toolCall('fg-health')
    // ast-grep-ignore: test-no-real-time-wait -- verifies the 150ms boundary settle timer stays cancelled past ACP_QUEUE_BOUNDARY_SETTLE_MS
    await new Promise((resolve) => setTimeout(resolve, ACP_QUEUE_BOUNDARY_SETTLE_MS + 60))
    await chat.rig.host.wakeQueuedMessages.andDeliver(HOST_TEST_SESSION)
    expect(chat.methods()).toEqual([PROMPT])

    // Tool finishes and model replies, then settles past usage_update while bg-server still runs:
    // now the queued message drains cleanly.
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'fg-health', status: 'completed' }
    })
    chat.say('Health check passed.')
    chat.endReply()
    const nextPrompt = await chat.request(PROMPT, 1)
    expect(nextPrompt.params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Wait until health check finishes.' }]
    })
    chat.agent.reply(chat.first, { stopReason: 'end_turn' })
    chat.say('Done.')
    chat.endReply()
    chat.agent.reply(nextPrompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.submissions(queuedId)).toMatchObject([{ dispatchState: 'accepted' }])
    })
  })

  it('keeps a queued follow-up waiting while an active model step, pre-tool narration, or foreground tool runs with no background work', async () => {
    const chat = await openAntigravityChat()
    // Queue BEFORE pre-tool narration: say -> usage_update -> tool_call with no background work
    // must NOT drain at usage_update before the tool call arrives.
    const queued = await chat.rig.send('Wait until the check finishes.', 'queue-if-active').result
    if (!queued.ok || !('queued' in queued.value)) {
      throw new Error(`Expected queued user message: ${JSON.stringify(queued)}`)
    }
    const queuedId = queued.value.queued.messageId

    chat.say('Running a quick check.')
    chat.endReply()
    await chat.rig.host.wakeQueuedMessages.andDeliver(HOST_TEST_SESSION)
    expect(chat.methods()).toEqual([PROMPT])

    await chat.toolCall('fg-tool')
    await chat.rig.host.wakeQueuedMessages.andDeliver(HOST_TEST_SESSION)
    expect(chat.methods()).toEqual([PROMPT])

    // Even a final text reply + usage_update with NO background work waits past the settle delay
    // for the normal end_turn rather than racing end_turn with a concurrent prompt.
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'fg-tool', status: 'completed' }
    })
    chat.say('Check complete.')
    chat.endReply()
    // ast-grep-ignore: test-no-real-time-wait -- verifies the 150ms boundary settle timer stays cancelled past ACP_QUEUE_BOUNDARY_SETTLE_MS
    await new Promise((resolve) => setTimeout(resolve, ACP_QUEUE_BOUNDARY_SETTLE_MS + 60))
    await chat.rig.host.wakeQueuedMessages.andDeliver(HOST_TEST_SESSION)
    expect(chat.methods()).toEqual([PROMPT])

    // Normal end_turn ends turn 1 and drains the queued follow-up cleanly as a fresh turn.
    chat.agent.reply(chat.first, { stopReason: 'end_turn' })
    const nextPrompt = await chat.request(PROMPT, 1)
    expect(nextPrompt.params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Wait until the check finishes.' }]
    })
    chat.say('Handled follow-up.')
    chat.endReply()
    chat.agent.reply(nextPrompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.submissions(queuedId)).toMatchObject([{ dispatchState: 'accepted' }])
    })
  })

  it('keeps mail from overtaking a non-mail send while it is still preparing for dispatch', async () => {
    const chat = await openAntigravityChat()
    let releasePrep!: () => void
    const prepHeld = new Promise<void>((resolve) => {
      releasePrep = resolve
    })
    const dispatched = chat.adapter.dispatch({
      sessionId: HOST_TEST_SESSION,
      fence: 1,
      clientMessageId: 'preparing-user',
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Slow-preparing user message.' }]
      },
      beforeDispatch: () => prepHeld
    })
    await vi.waitFor(() => expect(chat.adapter.steeringMode?.(HOST_TEST_SESSION)).toBe('queue'))
    const mailId = await chat.mail('Concurrent mail during prep.')
    await chat.rig.host.wakeQueuedMessages.andDeliver(HOST_TEST_SESSION)
    expect(chat.methods()).toEqual([PROMPT])

    releasePrep()
    await dispatched
    const mailPrompt = await chat.request(PROMPT, 2)
    const prompts = chat.agent.frames.filter(({ method }) => method === PROMPT)
    expect(prompts[1]!.params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Slow-preparing user message.' }]
    })
    expect(mailPrompt.params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Concurrent mail during prep.' }]
    })
    chat.agent.reply(chat.first, { stopReason: 'end_turn' })
    chat.agent.reply(prompts[1]!, { stopReason: 'end_turn' })
    chat.agent.reply(mailPrompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.submissions(mailId)).toMatchObject([{ dispatchState: 'accepted' }])
    })
  })

  it('refuses to switch permissions while an Antigravity child still holds an in-flight concurrent steer', async () => {
    const chat = await openAntigravityChat({ stopGraceMs: 1 })
    const draft = await chat.mail()
    const steer = await chat.request(PROMPT, 1)

    expect(
      await chat.adapter.settlePermissionTransition({
        sessionId: HOST_TEST_SESSION,
        fence: 1,
        mode: 'full-access'
      })
    ).toBe(false)

    await chat.finish('cancelled')
    chat.agent.reply(steer, { stopReason: 'cancelled' })
    await eventually(async () => {
      expect(await chat.submissions(draft)).toMatchObject([{ dispatchState: 'accepted' }])
    })
  })

  /** The owner's prompt hands off to a peer and agy gets the peer's mail mid-tool; answersAtOnce
   *  decides whether the answer lands in the mail's turn or the owner's. */
  async function answerMidTurnMail(answersAtOnce: boolean) {
    const chat = await openAntigravityChat()
    const tool = (sessionUpdate: string, status: string) =>
      chat.agent.notify('session/update', {
        sessionId: SESSION,
        update: { sessionUpdate, toolCallId: 'call-1', title: 'topo orchestration send', status }
      })
    chat.say('Handing off.')
    chat.endReply()
    tool('tool_call', 'pending')
    const mail = await chat.mail("The peer's reply.")
    const steer = await chat.request(PROMPT, 1)
    if (answersAtOnce) {
      chat.agent.reply(chat.first, { stopReason: 'end_turn' })
    }
    tool('tool_call_update', 'completed')
    chat.say('The answer.')
    chat.endReply()
    if (!answersAtOnce) {
      chat.agent.reply(chat.first, { stopReason: 'end_turn' })
    }
    chat.agent.reply(steer, { stopReason: 'end_turn' })
    return {
      operations: [chat.firstSend, mail],
      reads: await chat.rig.host.journalReads(HOST_TEST_SESSION)
    }
  }

  it.each([
    ['answers the running prompt as the mail arrives', true, [null, 'The answer.']],
    ['answers the running prompt after its reply', false, ['The answer.', null]]
  ] as const)(
    'gives a bot group the reply once, under the message whose turn holds it, when agy %s',
    async (_, answersAtOnce, replies) => {
      const { operations, reads } = await answerMidTurnMail(answersAtOnce)
      await eventually(async () => {
        const { snapshot } = await reads.operationWindow({
          operationIds: operations,
          throughAnchoredTurns: true,
          anchorsOnly: true,
          withoutToolOutput: true
        })
        const read = indexBotGroupJournal(snapshot)
        expect(operations.map((operation) => botGroupCompletedText(read(operation)))).toEqual(
          replies
        )
      })
    }
  )
})

it('never interrupts or steers a different ACP turn for a stale live batch', async () => {
  const { adapter, methods } = await openAntigravityChat()
  const blocks = [{ type: 'text' as const, text: 'batch' }]
  const body = { kind: 'message' as const, role: 'user' as const, blocks }
  const base = { sessionId: HOST_TEST_SESSION, fence: 1, clientMessageId: 'b', body }
  const out = { outcome: { state: 'rejected', rejection: { neverReachedAgent: true } } }
  await expect(adapter.dispatch({ ...base, liveTurnId: 'stale' })).rejects.toMatchObject(out)
  expect(methods()).toEqual([PROMPT])
})
