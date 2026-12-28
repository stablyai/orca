import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { CURSOR_LAUNCH_SPEC } from '../../cursor/cursor-acp-launch-spec'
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
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

function ompConfig(model: string, effort: string) {
  const select = (category: string, currentValue: string, choices: string[]) => ({
    id: category,
    name: category,
    type: 'select',
    category,
    currentValue,
    options: choices.map((value) => ({ name: value, value }))
  })
  return [
    select('model', model, ['p/a', 'p/b', 'p/c']),
    select('thought_level', effort, ['low', 'high'])
  ]
}

async function openChat(
  meta: unknown,
  provider: 'omp' | 'cursor' = 'omp',
  options: {
    dialect?: AcpDialect
    stopGraceMs?: number
    onClose?: (child: FakeAcpChild) => Promise<boolean>
    /** Launches on this model and opens with a slash command instead of plain text. */
    commandOn?: { model: string; effort: string }
  } = {}
) {
  const spec = {
    ...(provider === 'omp' ? acpLaunchSpecFor('omp')! : CURSOR_LAUNCH_SPEC),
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
        agentCapabilities: { sessionCapabilities: { resume: {} } },
        ...(meta === undefined ? {} : { _meta: meta })
      })
    )
    const models = { currentModelId: 'm', availableModels: [{ modelId: 'm', name: 'M' }] }
    const opened = options.commandOn ? { configOptions: ompConfig('p/a', 'low') } : { models }
    next.on('session/new', (r) => next.reply(r, { sessionId: SESSION, ...opened }))
    next.on('session/resume', (r) => next.reply(r, { sessionId: SESSION, ...opened }))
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
    launchModel: options.commandOn?.model,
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
        variable: provider === 'omp' ? 'PI_CODING_AGENT_DIR' : 'CURSOR_CONFIG_DIR',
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
  const send = options.commandOn
    ? rig.send('/switch', undefined, { carried: options.commandOn })
    : rig.send('Keep working.')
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
  const mail = async () => {
    const result = await rig.send(MAIL_TEXT, 'queue-if-active', { internal: true, from: MAIL })
      .result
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

describe('ACP orchestration mail steering', () => {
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
})

it('saves an OMP command switch, but no late report overwrites the saved pick', async () => {
  const { rig, agent, finish, request } = await openChat(undefined, 'omp', {
    commandOn: { model: '@fast:low', effort: 'low' }
  })
  const saved = () => rig.store.getRecord(HOST_TEST_SESSION)?.options
  const report = async (model: string, effort: string) => {
    agent.notify('session/update', {
      sessionId: SESSION,
      update: { sessionUpdate: 'config_option_update', configOptions: ompConfig(model, effort) }
    })
    await rig.host.readOptions(HOST_TEST_SESSION)
  }
  await report('p/a', 'low')
  expect(saved()).toMatchObject({ model: '@fast:low', effort: 'low' })
  await report('p/b', 'low')
  await report('p/b', 'high')
  await finish()
  expect(saved()).toMatchObject({ model: 'p/b', effort: 'high' })

  expect(await rig.send('Next').result).toMatchObject({ ok: true })
  expect((await request(PROMPT, 1)).params).toMatchObject({
    prompt: [{ type: 'text', text: 'Next' }]
  })
  await report('p/a', 'low')
  expect(saved()).toMatchObject({ model: 'p/b', effort: 'high' })

  const pick = { key: 'model', value: 'p/c' }
  expect(
    await rig.host.setOption(QUEUED_RIG_CALLER, {
      envelope: rig.envelope(pick, 'agentSession.setOption', hostTestOperationId()),
      ...pick
    })
  ).toMatchObject({ ok: true })
  await report('p/b', 'high')
  expect(saved()?.model).toBe('p/c')
})
