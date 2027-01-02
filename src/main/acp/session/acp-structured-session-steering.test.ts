import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { CURSOR_LAUNCH_SPEC } from '../../cursor/cursor-acp-launch-spec'
import { DSH_LAUNCH_SPEC } from '../../dsh/dsh-acp-launch-spec'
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
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_sender', dispatchId: null, messages: [] }
}
const EXTENSION = '_session/steering'
const PROMPT = 'session/prompt'
const CANCEL = 'session/cancel'
const SESSION = 'native-session'
const MAIL_TEXT = 'Follow the coordinator instructions.'
const STEERING = { steering: { supported: true } }
const CHATS = {
  hermes: { spec: acpLaunchSpecFor('hermes')!, home: 'HERMES_HOME' },
  omp: { spec: acpLaunchSpecFor('omp')!, home: 'PI_CODING_AGENT_DIR' },
  cursor: { spec: CURSOR_LAUNCH_SPEC, home: 'CURSOR_CONFIG_DIR' },
  dsh: { spec: DSH_LAUNCH_SPEC, home: 'DSH_HOME' }
} as const
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

async function openChat(
  meta: unknown,
  provider: keyof typeof CHATS = 'omp',
  options: {
    dialect?: AcpDialect
    agentInfo?: { name: string; version: string }
    stopGraceMs?: number
    onClose?: (child: FakeAcpChild) => Promise<boolean>
  } = {}
) {
  const spec = {
    ...CHATS[provider].spec,
    ...(options.dialect ? { dialect: options.dialect } : {}),
    resumePreference: 'resume' as const
  }
  const agentsList: AcpScriptedAgent[] = []
  const makeAgent = () => {
    const next = new AcpScriptedAgent()
    next.on('initialize', (request) =>
      next.reply(request, {
        protocolVersion: 1,
        ...(provider === 'omp'
          ? { agentInfo: { name: 'omp', title: 'omp', version: '19.1.0' } }
          : {}),
        ...(options.agentInfo ? { agentInfo: options.agentInfo } : {}),
        agentCapabilities: {
          sessionCapabilities: { resume: {} },
          ...(provider === 'hermes' ? { promptCapabilities: { image: true } } : {})
        },
        ...(meta === undefined ? {} : { _meta: meta })
      })
    )
    const models = { currentModelId: 'm', availableModels: [{ modelId: 'm', name: 'M' }] }
    next.on('session/new', (r) => next.reply(r, { sessionId: SESSION, models }))
    if (provider === 'hermes') {
      next.on('session/set_config_option', (request) =>
        next.reply(request, {
          configOptions: [
            {
              id: 'mode',
              category: 'mode',
              name: 'Permission mode',
              type: 'select',
              currentValue: 'ask',
              options: [{ value: 'ask', name: 'Ask' }]
            }
          ]
        })
      )
    }
    next.on('session/resume', (r) => next.reply(r, { sessionId: SESSION, models }))
    agentsList.push(next)
    return next
  }
  const agent = makeAgent()
  const resume = (id?: string) =>
    id ? { sessionId: id, key: id, mayBeUnsaved: async () => false, lossKeys: [] } : null
  const launch = async (input?: {
    identity?: { providerHandle?: { nativeId: string } | null }
  }) => ({
    spec,
    command: spec.command,
    prefixArgs: [],
    args: [],
    cwd: tmpdir(),
    env: {},
    envToDelete: [],
    fullAccess: false,
    resume: resume(input?.identity?.providerHandle?.nativeId)
  })
  let host: StructuredAgentSessionHost | undefined
  let connectCount = 0
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: () => launch(),
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: options.stopGraceMs ?? 4_000,
    connect: (input, connectOptions) => {
      const child = new FakeAcpChild(
        input,
        connectOptions,
        connectCount++ === 0 ? agent : makeAgent()
      )
      if (options.onClose) {
        child.proveClose = () => options.onClose!(child)
      }
      return child
    },
    onDispatchSettledLate: (settlement) => host?.mutations.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider,
      agent: provider,
      providerHandle: undefined,
      accountHome: {
        variable: CHATS[provider].home,
        path: join(tmpdir(), 'agent-account')
      }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agentsList.forEach((scripted) => scripted.close())
  })
  const request = async (method: string, index = 0, target = agent, timeout?: number) => {
    const frames = () => target.frames.filter((frame) => frame.method === method)
    await vi.waitFor(
      () => expect(frames(), JSON.stringify(target.frames)).toHaveLength(index + 1),
      timeout ? { timeout } : undefined
    )
    return frames()[index]!
  }
  const send = rig.send('Keep working.', undefined, { typedBy: { by: 'host' } })
  expect(await send.result).toMatchObject({ ok: true })
  const first = await request(PROMPT)
  await eventually(async () => {
    expect(await rig.submission(send.id)).toMatchObject({ dispatchState: 'accepted' })
  })
  const finish = async (
    stopReason: 'end_turn' | 'cancelled' = 'end_turn',
    usage?: {
      inputTokens: number
      outputTokens: number
      totalTokens: number
      cachedReadTokens?: number
    }
  ) => {
    agent.reply(first, { stopReason, ...(usage ? { usage } : {}) })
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
  const mail = async (imagePath?: string) => {
    const result = await rig.send(MAIL_TEXT, 'queue-if-active', {
      internal: true,
      from: MAIL,
      imagePath
    }).result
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
  // The chat's turn rows, oldest first, once `count` have ended. A read racing a write is refused, so each one retries.
  const endedTurns = (count: number) =>
    vi.waitFor(async () => {
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      const turns = (history.ok ? history.page.items : []).flatMap((item) =>
        item.body.kind === 'turn' ? [item.body] : []
      )
      expect(turns.filter((turn) => turn.state !== 'running')).toHaveLength(count)
      return turns
    }, 10_000)
  const methods = () =>
    agent.frames
      .map(({ method }) => method)
      .filter((method) => method === PROMPT || method === CANCEL || method === EXTENSION)
  return {
    rig,
    agent,
    agentsList,
    adapter,
    request,
    finish,
    mail,
    submissions,
    methods,
    send,
    first,
    endedTurns
  }
}

async function openHermes(version: string) {
  const chat = await openChat(undefined, 'hermes', { agentInfo: { name: 'hermes-agent', version } })
  chat.agent.notify('session/update', {
    sessionId: SESSION,
    update: {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'steer', description: 'Steer the running turn' }]
    }
  })
  await chat.rig.host.flushStreamedEvents(HOST_TEST_SESSION)
  return chat
}

describe('ACP orchestration mail steering', () => {
  it('holds mail for the next prompt when Hermes could drop an unconsumed steer', async () => {
    const chat = await openHermes('1.0.0')
    const draft = await chat.mail()
    expect(await chat.submissions(draft)).toHaveLength(0)
    await chat.finish()
    const next = await chat.request(PROMPT, 1)
    expect(next.params).toMatchObject({ prompt: [{ type: 'text', text: MAIL_TEXT }] })
    chat.agent.reply(next, { stopReason: 'end_turn' })
    await chat.endedTurns(2)
    expect(await chat.submissions(draft)).toMatchObject([{ dispatchState: 'accepted' }])
    expect(chat.methods()).toEqual([PROMPT, PROMPT])
  })

  it('records Hermes mail once in the running turn even when /steer answers first', async () => {
    const chat = await openHermes('1.0.1')
    const draft = await chat.mail()
    const steer = await chat.request(PROMPT, 1)
    expect(steer.params).toMatchObject({
      prompt: [{ type: 'text', text: '/steer Follow the coordinator instructions.' }]
    })
    const receipt = '⏩ Steer queued for the active turn: Follow the coordinator instructions.'
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: receipt } }
    })
    chat.agent.reply(steer, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.submissions(draft)).toMatchObject([
        { dispatchState: 'accepted', answeredInTurn: { via: 'steer' } }
      ])
    })
    await chat.finish()
    expect(await chat.endedTurns(1)).toHaveLength(1)
    expect(chat.methods()).toEqual([PROMPT, PROMPT])
    const history = await chat.rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    expect(
      history.ok &&
        history.page.items.filter(
          ({ body }) => body.kind === 'message' && body.role === 'assistant'
        )
    ).toEqual([])
  })

  it.each(['image', 'text refusal', 'in-flight refusal'] as const)(
    'delivers deferred Hermes mail once without blocking Send Now (%s)',
    async (reason) => {
      const chat = await openHermes('1.0.1')
      const png =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPYIRIBAAKsASUITZvHAAAAAElFTkSuQmCC'
      const imagePath = reason === 'image' ? join(chat.rig.root, 'notice.png') : undefined
      if (imagePath) {
        await writeFile(imagePath, Buffer.from(png, 'base64'))
      }
      const draft = await chat.mail(imagePath)
      const mailCommand = imagePath ? undefined : await chat.request(PROMPT, 1)
      if (mailCommand && reason === 'text refusal') {
        chat.agent.notify('session/update', {
          sessionId: SESSION,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '⚠️ Steer failed: not admitted' }
          }
        })
        chat.agent.reply(mailCommand, { stopReason: 'end_turn' })
      }
      await eventually(async () => {
        expect(await chat.submissions(draft)).toMatchObject([{ dispatchState: 'pending' }])
      })
      const correction = await chat.rig.send('Check the other file.', 'queue-if-active', {
        typedBy: { by: 'host' }
      }).result
      if (!correction.ok || !('queued' in correction.value)) {
        throw new Error('Expected a queued correction')
      }
      const correctionId = correction.value.queued.messageId
      expect(await chat.rig.sendNow(correctionId)).toMatchObject({ ok: true })
      if (mailCommand && reason === 'in-flight refusal') {
        await eventually(async () => {
          expect((await chat.rig.handoff(correctionId))?.handedOverAt).toBeDefined()
        })
        chat.agent.fail(mailCommand, -32602, 'not admitted')
      }
      const index = mailCommand ? 2 : 1
      const command = await chat.request(PROMPT, index)
      expect(command.params).toMatchObject({
        prompt: [{ type: 'text', text: '/steer Check the other file.' }]
      })
      chat.agent.reply(command, { stopReason: 'end_turn' })
      await eventually(async () => {
        expect(await chat.submissions(correctionId)).toMatchObject([
          { dispatchState: 'accepted', answeredInTurn: { via: 'steer' } }
        ])
      })
      await chat.finish()
      const notice = await chat.request(PROMPT, index + 1)
      expect(notice.params).toMatchObject({
        prompt: [
          { type: 'text', text: MAIL_TEXT },
          ...(imagePath ? [{ type: 'image', mimeType: 'image/png', data: png }] : [])
        ]
      })
      chat.agent.reply(notice, { stopReason: 'end_turn' })
      await chat.endedTurns(2)
      expect(await chat.submissions(draft)).toMatchObject([{ dispatchState: 'accepted' }])
      expect(chat.methods()).not.toContain(CANCEL)
    }
  )

  it('settles an injected card once and places its original message in the running turn', async () => {
    const chat = await openChat(STEERING)
    const draft = await chat.mail()
    const steer = await chat.request(EXTENSION)
    expect(steer.params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: MAIL_TEXT }]
    })
    chat.agent.reply(steer, { outcome: 'injected', queue: 'steering' })
    await eventually(async () => {
      expect(await chat.submissions(draft)).toMatchObject([
        { dispatchState: 'accepted', answeredInTurn: { via: 'steer' } }
      ])
    })
    const [delivery] = await chat.submissions(draft)
    const history = await chat.rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    expect(history).toMatchObject({
      ok: true,
      page: {
        items: expect.arrayContaining([
          expect.objectContaining({
            itemId: agentJournalSubmissionKey(delivery.clientMessageId),
            body: expect.objectContaining({ blocks: [{ type: 'text', text: MAIL_TEXT }] })
          }),
          expect.objectContaining({
            itemId: delivery.answeredInTurn!.turnItemId,
            body: expect.objectContaining({ kind: 'turn', state: 'running' })
          })
        ])
      }
    })
    await chat.finish()
    expect(chat.methods()).toEqual([PROMPT, EXTENSION])
    expect(await chat.submissions(draft)).toHaveLength(1)
  })

  it.each(['failed', 'malformed', 'rpc-error'] as const)(
    'waits for the original turn before prompting once on %s',
    async (failure) => {
      const chat = await openChat(STEERING)
      const draft = await chat.mail()
      const steer = await chat.request(EXTENSION)
      if (failure === 'failed') {
        chat.agent.reply(steer, { outcome: 'failed', reason: 'not admitted' })
      } else if (failure === 'malformed') {
        chat.agent.reply(steer, { outcome: 'unexpected' })
      } else {
        chat.agent.fail(steer, -32601, 'Method not found')
      }
      await chat.submissions(draft)
      expect(chat.methods()).toEqual([PROMPT, EXTENSION])
      await chat.finish()
      const next = await chat.request(PROMPT, 1)
      expect(next.params).toEqual({
        sessionId: SESSION,
        prompt: [{ type: 'text', text: MAIL_TEXT }]
      })
      chat.agent.reply(next, { stopReason: 'end_turn' })
      await eventually(async () => {
        expect(await chat.submissions(draft)).toMatchObject([{ dispatchState: 'accepted' }])
      })
      expect(chat.methods()).toEqual([PROMPT, EXTENSION, PROMPT])
    }
  )

  it('hands queued work to DSH during its own rounds, once it asks nothing', async () => {
    const chat = await openChat(undefined, 'dsh')
    const { agent, rig } = chat
    const prompt = (text: string) => ({ sessionId: SESSION, prompt: [{ type: 'text', text }] })
    const startRound = (round: number) =>
      agent.notify('session/update', {
        sessionId: SESSION,
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: `round-${round}`,
          content: { type: 'text', text: `Round ${round}` }
        }
      })
    const working = () =>
      vi.waitFor(() => expect(chat.adapter.queueBoundaryState(HOST_TEST_SESSION)).toBe('drain'))
    await chat.finish()
    startRound(1)
    await working()
    const question = agent.request(7, 'session/request_permission', {
      sessionId: SESSION,
      toolCall: { toolCallId: 'call-1', title: 'Run a command' },
      options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }]
    })
    const asked = await vi.waitFor(async () => {
      const page = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      const item = (page.ok ? page.page.items : []).find(({ body }) => body.kind === 'approval')
      expect(item).toBeDefined()
      return item!
    })
    expect(await rig.send('Also check this.', 'queue-if-active').result).toMatchObject({ ok: true })
    await rig.host.flushStreamedEvents(HOST_TEST_SESSION)
    expect(chat.methods()).toEqual([PROMPT])
    const answer = { itemId: asked.itemId, expectedRevision: asked.revision, optionId: 'yes' }
    const method = 'agentSession.respondTo:approval'
    await rig.host.mutations.respondToPrompt(QUEUED_RIG_CALLER, {
      envelope: rig.envelope(answer, method, hostTestOperationId()),
      kind: 'approval',
      ...answer
    })
    await question

    const next = await chat.request(PROMPT, 1)
    expect(next.params).toEqual(prompt('Also check this.'))
    agent.reply(next, { stopReason: 'end_turn' })
    await chat.endedTurns(3)
    startRound(2)
    await working()
    await chat.mail()
    expect((await chat.request(PROMPT, 2)).params).toEqual(prompt(MAIL_TEXT))
    expect(chat.methods()).toEqual([PROMPT, PROMPT, PROMPT])
  })

  it('ends a DSH turn that only waits for input with queued mail, never with a message', async () => {
    const chat = await openChat(undefined, 'dsh')
    const { agent, rig } = chat
    const call = (sessionUpdate: string, toolCallId: string, rest: object) =>
      agent.notify('session/update', {
        sessionId: SESSION,
        update: { sessionUpdate, toolCallId, ...rest }
      })
    expect(await rig.send('Also check this.', 'queue-if-active').result).toMatchObject({ ok: true })
    const draft = await chat.mail()
    call('tool_call', 'wait', { title: 'wait_agent', status: 'in_progress', rawInput: {} })
    await chat.request(CANCEL)
    call('tool_call_update', 'wait', { status: 'failed', content: [] })
    agent.reply(chat.first, { stopReason: 'cancelled' })
    expect((await chat.request(PROMPT, 1)).params).toEqual({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: MAIL_TEXT }]
    })
    await eventually(async () => {
      expect(await chat.submissions(draft)).toMatchObject([{ dispatchState: 'accepted' }])
    })
    expect(chat.methods()).toEqual([PROMPT, CANCEL, PROMPT])
  })

  it('cancels a working DSH turn for mail a person sends now', async () => {
    const chat = await openChat(undefined, 'dsh')
    const draft = await chat.mail()
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'bash',
        title: 'bash',
        status: 'in_progress',
        rawInput: {}
      }
    })
    expect(await chat.rig.sendNow(draft)).toMatchObject({ ok: true })
    await chat.request(CANCEL)
    expect(chat.methods()).toEqual([PROMPT, CANCEL])
  })
})
