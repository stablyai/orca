import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { journalDomainDatabasePath } from '../../native-chat/agent-session-journal/database/journal-host-database'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  type RigSendOptions
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionProviderHandleKey } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import Database from '../../sqlite/sync-database'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const SESSION = 'native-omp-session'
const PROMPT = 'session/prompt'
const OLD = 'provider/old'
const ADDED = 'provider/added'
const REFUSED = 'provider/refused'
const MAIL: RigSendOptions = {
  internal: true,
  from: {
    kind: 'agent',
    senders: [],
    orchestration: { message: 'mail-notice', mailbox: 'fixture', dispatchId: null, messages: [] }
  }
}
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

function param(frame: { params?: unknown }, key: string): unknown {
  const { params } = frame
  return typeof params === 'object' && params !== null && key in params
    ? Reflect.get(params, key)
    : undefined
}

function textOf(frame: { params?: unknown }): string {
  const prompt = param(frame, 'prompt')
  return (Array.isArray(prompt) ? prompt : [])
    .map((block: unknown) =>
      typeof block === 'object' &&
      block !== null &&
      'text' in block &&
      typeof block.text === 'string'
        ? block.text
        : ''
    )
    .join('')
}

/** Each child lists ADDED only if it started after ADDED was added; `/model` answers `reply` for
 *  what its list lacks. */
async function openOmpChat(
  reply: (model: string) => string,
  accepting = new Set<string>(),
  native: {
    resumesOn?: string
    steering?: true
    losesSession?: true
    freshlyListsModel?: () => Promise<boolean>
  } = {}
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
      resume: id
        ? {
            sessionId: id,
            key: agentSessionProviderHandleKey({ transport: 'acp', agent: 'omp', nativeId: id }),
            mayBeUnsaved: async () => false,
            lossKeys: []
          }
        : null
    }
  }
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: () => launch(),
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 1_000,
    // Orca's catalog lists both: one a fresh process accepts, one every process refuses.
    freshlyListsModel:
      native.freshlyListsModel ??
      (async (_sessionId, model) => model === ADDED || model === REFUSED),
    connect: (input, options) => {
      const agent = new AcpScriptedAgent()
      const lists = agents.length > 0 ? [OLD, ADDED] : [OLD]
      const models = {
        currentModelId: OLD,
        availableModels: lists.map((modelId) => ({ modelId, name: modelId }))
      }
      agent.on('initialize', (frame) =>
        agent.reply(frame, {
          protocolVersion: 1,
          ...(native.steering ? { _meta: { steering: { supported: true } } } : {}),
          agentInfo: { name: 'omp', title: 'omp', version: '19.4.9' },
          agentCapabilities: { sessionCapabilities: { resume: {} } }
        })
      )
      const opens = agents.length > 0 ? 'blank-omp-session' : SESSION
      agent.on('session/new', (frame) => agent.reply(frame, { sessionId: opens, models }))
      agent.on('session/resume', (frame) =>
        native.losesSession
          ? // OMP 19.4.9's own answer for a session it cannot find.
            agent.fail(frame, -32603, 'Internal error', {
              details: `ACP session not found: ${SESSION}`
            })
          : agent.reply(frame, {
              sessionId: SESSION,
              models: { ...models, currentModelId: native.resumesOn ?? OLD }
            })
      )
      agent.on('_session/steering', (frame) => agent.reply(frame, { outcome: 'injected' }))
      agent.on('session/set_model', (frame) => {
        const model = String(param(frame, 'modelId') ?? '')
        if (lists.includes(model) || accepting.has(model)) {
          agent.reply(frame, {})
          return
        }
        agent.fail(frame, -32603, 'Unknown model', { details: `Unknown ACP model: ${model}` })
      })
      agent.on(PROMPT, (frame) => {
        if (!textOf(frame).startsWith('/model ')) {
          return
        }
        const model = textOf(frame).slice('/model '.length).trim()
        agent.notify('session/update', {
          sessionId: SESSION,
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: `model-${model}`,
            content: { type: 'text', text: reply(model) }
          }
        })
        agent.reply(frame, { stopReason: 'end_turn' })
      })
      agents.push(agent)
      const child = new FakeAcpChild(input, options, agent)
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
    agents.forEach((agent) => agent.close())
  })
  const work = (agent: AcpScriptedAgent) =>
    agent.frames.filter((frame) => frame.method === PROMPT && !textOf(frame).startsWith('/model '))
  const send = (text: string, model: string, options: RigSendOptions = {}) =>
    rig.send(text, undefined, {
      ...options,
      carried: { model },
      fence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    })
  const mail = (text: string, model: string) => send(text, model, MAIL)
  const queue = (text: string, model: string, options: RigSendOptions = {}) =>
    rig.send(text, 'queue-if-active', { ...options, carried: { model }, fence: 1 })
  /** What the model picker saves on the chat. */
  const pick = (model: string) =>
    rig.store.replaceSessionOptions({
      sessionId: HOST_TEST_SESSION,
      fence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence,
      options: { model },
      now: HOST_TEST_NOW
    })
  const finish = async (agent: AcpScriptedAgent, id: string, nth = 0) => {
    await vi.waitFor(() => expect(work(agent)).toHaveLength(nth + 1))
    agent.reply(work(agent)[nth]!, { stopReason: 'end_turn' })
    await eventually(async () => {
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({
              body: expect.objectContaining({
                kind: 'turn',
                userItemId: agentJournalSubmissionKey(id),
                state: 'completed'
              })
            })
          ])
        }
      })
    })
  }
  const rejected = async (id: string) =>
    eventually(async () => {
      expect(await rig.submission(id)).toMatchObject({ dispatchState: 'rejected' })
    })
  /** A card saved before the single-list format carries no `unattended` flag. */
  const forgetAuthorFlag = async (messageId: string) => {
    const db = new Database(journalDomainDatabasePath(rig.root))
    db.prepare(
      `UPDATE journal_queue_cards SET payload_json=json_remove(payload_json,'$.unattended')
        WHERE message_id=?`
    ).run(messageId)
    db.close()
    expect(await rig.journal().queuedMessages.get(messageId)).not.toHaveProperty('unattended')
  }
  return {
    forgetAuthorFlag,
    agents,
    children,
    work,
    send,
    mail,
    queue,
    pick,
    drafts: rig.drafts,
    journal: rig.journal,
    queuePause: rig.queuePause,
    resume: rig.resume,
    finish,
    rejected,
    stop: rig.stop,
    submission: rig.submission
  }
}

describe('OMP stale model list recycle', () => {
  it('delivers on a fresh child that lists the model, and recycles at most once for a model every child refuses', async () => {
    const accepting = new Set<string>()
    const chat = await openOmpChat(
      (model) => `Unknown model: ${model}. Use ACP session/setModel instead.`,
      accepting
    )
    const first = chat.mail('Start on old.', OLD)
    expect(await first.result).toMatchObject({ ok: true })
    await chat.finish(chat.agents[0]!, first.id)

    // ADDED was added after the first child started: it refuses, a fresh one takes the same mail.
    const added = chat.mail('Use the added model.', ADDED)
    expect(await added.result).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(chat.agents).toHaveLength(2))
    expect(chat.children[0]!.exited).toBe(true)
    expect(chat.work(chat.agents[0]!)).toHaveLength(1)
    await vi.waitFor(() =>
      expect(chat.work(chat.agents[1]!)[0]?.params ?? {}).toMatchObject({
        prompt: [{ type: 'text', text: expect.stringContaining('Use the added model.') }]
      })
    )
    await chat.finish(chat.agents[1]!, added.id)

    // A resent mail carries a new id each time; only the first refusal recycles.
    const ids = new Set<string>()
    for (const attempt of [1, 2, 3]) {
      const resent = chat.mail(`Try the refused model (${attempt}).`, REFUSED)
      ids.add(resent.id)
      expect(await resent.result).toMatchObject({ ok: true })
      await chat.rejected(resent.id)
    }
    expect(ids.size).toBe(3)
    expect(chat.agents).toHaveLength(3)
    expect(chat.children[1]!.exited).toBe(true)
    expect(chat.children[2]!.exited).toBe(false)
    expect(chat.work(chat.agents[2]!)).toHaveLength(0)

    // A turn the child runs on that model clears the claim, so a later refusal recycles once more.
    accepting.add(REFUSED)
    const taken = chat.mail('Now it is accepted.', REFUSED)
    expect(await taken.result).toMatchObject({ ok: true })
    await chat.finish(chat.agents[2]!, taken.id)
    const back = chat.mail('Back to old.', OLD)
    expect(await back.result).toMatchObject({ ok: true })
    await chat.finish(chat.agents[2]!, back.id, 1)
    accepting.delete(REFUSED)
    const again = chat.mail('Refused again.', REFUSED)
    expect(await again.result).toMatchObject({ ok: true })
    await chat.rejected(again.id)
    expect(chat.agents).toHaveLength(4)
    expect(chat.children[2]!.exited).toBe(true)
  })

  it.each([
    ['service', { service: { key: 'dev-server', state: 'ready' } }],
    ['subagent', { results: [], projectAgentsDir: null }]
  ])('keeps the child while its turn left a %s running', async (_work, details) => {
    const chat = await openOmpChat((model) => `Unknown model: ${model}.`)
    const first = chat.mail('Start background work.', OLD)
    expect(await first.result).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(chat.work(chat.agents[0]!)).toHaveLength(1))
    chat.agents[0]!.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'background',
        title: 'background',
        status: 'completed',
        rawOutput: { details }
      }
    })
    await chat.finish(chat.agents[0]!, first.id)

    const refused = chat.mail('Use the added model.', ADDED)
    expect(await refused.result).toMatchObject({ ok: true })
    await chat.rejected(refused.id)
    expect(chat.agents).toHaveLength(1)
    expect(chat.children[0]!.exited).toBe(false)
  })

  it('clears the claim when the reopened child already runs the model', async () => {
    const chat = await openOmpChat((model) => `Unknown model: ${model}.`, undefined, {
      resumesOn: REFUSED
    })
    const first = chat.mail('Start on old.', OLD)
    expect(await first.result).toMatchObject({ ok: true })
    await chat.finish(chat.agents[0]!, first.id)
    const taken = chat.mail('Recycle onto the model.', REFUSED)
    expect(await taken.result).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(chat.agents).toHaveLength(2))
    await chat.finish(chat.agents[1]!, taken.id)

    const back = chat.mail('Back to old.', OLD)
    expect(await back.result).toMatchObject({ ok: true })
    await chat.finish(chat.agents[1]!, back.id, 1)
    const again = chat.mail('Refused later.', REFUSED)
    expect(await again.result).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(chat.agents).toHaveLength(3))
    await chat.finish(chat.agents[2]!, again.id)
  })

  it('keeps the claim when mail for the model joins a turn on another model', async () => {
    const chat = await openOmpChat((model) => `Unknown model: ${model}.`, undefined, {
      steering: true
    })
    const first = chat.mail('Start on old.', OLD)
    expect(await first.result).toMatchObject({ ok: true })
    await chat.finish(chat.agents[0]!, first.id)
    const refused = chat.mail('Try the refused model.', REFUSED)
    expect(await refused.result).toMatchObject({ ok: true })
    await chat.rejected(refused.id)
    expect(chat.agents).toHaveLength(2)

    const running = chat.mail('Work on old.', OLD)
    expect(await running.result).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(chat.work(chat.agents[1]!)).toHaveLength(1))
    const joined = chat.mail('Join the running turn.', REFUSED)
    expect(await joined.result).toMatchObject({ ok: true })
    await vi.waitFor(() =>
      expect(chat.agents[1]!.frames.some((f) => f.method === '_session/steering')).toBe(true)
    )
    await chat.finish(chat.agents[1]!, running.id)

    const resent = chat.mail('Try the refused model again.', REFUSED)
    expect(await resent.result).toMatchObject({ ok: true })
    await chat.rejected(resent.id)
    expect(chat.agents).toHaveLength(2)
  })

  it("returns a person's message when the restart lost the conversation it belongs to", async () => {
    const chat = await openOmpChat((model) => `Unknown model: ${model}.`, undefined, {
      losesSession: true
    })
    const first = chat.send('Start on old.', OLD)
    expect(await first.result).toMatchObject({ ok: true })
    await chat.finish(chat.agents[0]!, first.id)

    const lost = chat.send('Continue on the added model.', ADDED)
    expect(await lost.result).toMatchObject({ ok: true })
    await chat.rejected(lost.id)
    expect(chat.agents).toHaveLength(2)
    expect(chat.work(chat.agents[1]!)).toHaveLength(0)

    // Sent again, it is the person's choice to go on without the earlier conversation.
    const resent = chat.send('Continue anyway.', ADDED)
    expect(await resent.result).toMatchObject({ ok: true })
    await chat.finish(chat.agents[1]!, resent.id)
    expect(chat.agents).toHaveLength(2)
  })

  it("holds the person's next queued message when it returns the one before it", async () => {
    let listed!: (value: boolean) => void
    const freshlyListsModel = vi.fn(() => new Promise<boolean>((resolve) => (listed = resolve)))
    const chat = await openOmpChat((model) => `Unknown model: ${model}.`, undefined, {
      losesSession: true,
      freshlyListsModel
    })
    const first = chat.send('Start on old.', OLD)
    expect(await first.result).toMatchObject({ ok: true })
    await chat.finish(chat.agents[0]!, first.id)

    const lost = chat.send('Continue on the added model.', ADDED)
    expect(await lost.result).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(freshlyListsModel).toHaveBeenCalledOnce())
    const next = chat.queue('Then this.', ADDED)
    expect(await next.result).toMatchObject({ ok: true, value: { queued: {} } })
    listed(true)
    await chat.rejected(lost.id)

    // Mail runs, and its turns do not release the person's card.
    for (const [nth, text] of ['First mail.', 'Second mail.'].entries()) {
      const mailed = chat.mail(text, ADDED)
      expect(await mailed.result).toMatchObject({ ok: true })
      await vi.waitFor(() => expect(chat.work(chat.agents[1]!)).toHaveLength(nth + 1))
      expect(textOf(chat.work(chat.agents[1]!)[nth]!)).toContain(text)
      await chat.finish(chat.agents[1]!, mailed.id, nth)
    }
    expect(await chat.drafts()).toMatchObject([{ messageId: next.id, state: 'waiting' }])
  })

  it.each([
    ['', false],
    [' and saving the hold failed', true]
  ])(
    'sends a returned card once, on Resume, after a restart lost the conversation%s',
    async (_what, unsaved) => {
      const chat = await openOmpChat((model) => `Unknown model: ${model}.`, undefined, {
        losesSession: true
      })
      const first = chat.send('Start on old.', OLD)
      expect(await first.result).toMatchObject({ ok: true })
      await vi.waitFor(() => expect(chat.work(chat.agents[0]!)).toHaveLength(1))
      const card = chat.queue('Queued on the added model.', ADDED)
      expect(await card.result).toMatchObject({ ok: true, value: { queued: {} } })
      // Agent mail waiting behind it keeps running.
      const mailed = chat.queue('Agent mail.', ADDED, MAIL)
      expect(await mailed.result).toMatchObject({ ok: true, value: { queued: {} } })
      if (unsaved) {
        const journal = chat.journal()
        const write = journal.write.bind(journal)
        vi.spyOn(journal, 'write').mockImplementation((operation, prepare) =>
          operation.kind === 'queue-reopen-mark'
            ? Promise.reject(new Error('disk full'))
            : write(operation, prepare)
        )
      }
      await chat.finish(chat.agents[0]!, first.id)

      const sent = () => chat.work(chat.agents[1]!).map(textOf)
      const mail = expect.stringContaining('Agent mail.')
      await vi.waitFor(() => expect(sent()).toEqual([mail]))
      chat.agents[1]!.reply(chat.work(chat.agents[1]!)[0]!, { stopReason: 'end_turn' })
      await eventually(async () => expect(await chat.queuePause()).toEqual({ reason: 'restarted' }))
      expect(await chat.drafts()).toMatchObject([{ messageId: card.id, state: 'waiting' }])

      expect(await chat.resume()).toMatchObject({ ok: true })
      await vi.waitFor(() => expect(sent()).toEqual([mail, 'Queued on the added model.']))
      chat.agents[1]!.reply(chat.work(chat.agents[1]!)[1]!, { stopReason: 'end_turn' })
      const later = chat.mail('Later mail.', ADDED)
      expect(await later.result).toMatchObject({ ok: true })
      await vi.waitFor(() =>
        expect(sent()).toEqual([
          mail,
          'Queued on the added model.',
          expect.stringContaining('Later mail.')
        ])
      )
      expect(await chat.drafts()).toEqual([])
    }
  )

  it.each([
    ['waits behind the returned one', true],
    ['is the returned one', false]
  ])('keeps an older card with no author flag held when it %s', async (_what, behind) => {
    const chat = await openOmpChat((model) => `Unknown model: ${model}.`, undefined, {
      losesSession: true
    })
    const first = chat.send('Start on old.', OLD)
    expect(await first.result).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(chat.work(chat.agents[0]!)).toHaveLength(1))
    const held: string[] = []
    for (const text of behind ? ["The person's card.", 'Older card.'] : ['Older card.']) {
      const queued = chat.queue(text, ADDED)
      expect(await queued.result).toMatchObject({ ok: true, value: { queued: {} } })
      held.push(queued.id)
    }
    await chat.forgetAuthorFlag(held.at(-1)!)
    const internal = chat.queue('Internal card.', ADDED, { internal: true })
    expect(await internal.result).toMatchObject({ ok: true, value: { queued: {} } })
    await chat.finish(chat.agents[0]!, first.id)

    await vi.waitFor(() =>
      expect(chat.work(chat.agents[1]!).map(textOf)).toEqual(['Internal card.'])
    )
    chat.agents[1]!.reply(chat.work(chat.agents[1]!)[0]!, { stopReason: 'end_turn' })
    // Later mail running next shows the queue drained past the held cards.
    const mailed = chat.mail('After.', ADDED)
    expect(await mailed.result).toMatchObject({ ok: true })
    await vi.waitFor(() =>
      expect(chat.work(chat.agents[1]!).map(textOf)).toEqual([
        'Internal card.',
        expect.stringContaining('After.')
      ])
    )
    expect(await chat.drafts()).toMatchObject(
      held.map((messageId) => ({ messageId, state: 'waiting' }))
    )
  })

  it.each([
    ['card no person sent', { internal: true }],
    [
      'connector message, whose sender has no Resume',
      { internal: true, personsMessage: true, origin: 'connector' }
    ]
  ] as const)('still delivers a queued %s', async (_what, sender) => {
    const chat = await openOmpChat((model) => `Unknown model: ${model}.`, undefined, {
      losesSession: true
    })
    const first = chat.send('Start on old.', OLD)
    expect(await first.result).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(chat.work(chat.agents[0]!)).toHaveLength(1))
    const card = chat.queue('Queued card.', ADDED, sender)
    expect(await card.result).toMatchObject({ ok: true, value: { queued: {} } })
    // A connector's message runs on the chat's model, so the switch comes from there.
    await chat.pick(ADDED)
    await chat.finish(chat.agents[0]!, first.id)

    await vi.waitFor(() => expect(chat.work(chat.agents[1]!).map(textOf)).toEqual(['Queued card.']))
  })

  it.each([
    ["a person's first message, with no conversation to lose", 'send', false],
    ['agent mail, which the mail lane would only resend', 'mail', true]
  ] as const)('still delivers %s', async (_what, via, exchanged) => {
    const chat = await openOmpChat((model) => `Unknown model: ${model}.`, undefined, {
      losesSession: true
    })
    if (exchanged) {
      const first = chat.mail('Start on old.', OLD)
      expect(await first.result).toMatchObject({ ok: true })
      await chat.finish(chat.agents[0]!, first.id)
    }
    const added = chat[via]('Use the added model.', ADDED)
    expect(await added.result).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(chat.agents).toHaveLength(2))
    await chat.finish(chat.agents[1]!, added.id)
  })

  it('releases a stopped message and delivers the next while the catalog is still listing', async () => {
    const freshlyListsModel = vi.fn(() => new Promise<boolean>(() => {}))
    const chat = await openOmpChat((model) => `Unknown model: ${model}.`, undefined, {
      freshlyListsModel
    })
    const first = chat.send('Start on old.', OLD)
    expect(await first.result).toMatchObject({ ok: true })
    await chat.finish(chat.agents[0]!, first.id)

    const stopped = chat.send('Use the added model.', ADDED)
    expect(await stopped.result).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(freshlyListsModel).toHaveBeenCalledOnce())
    expect(await chat.stop()).toMatchObject({ ok: true })
    await chat.rejected(stopped.id)
    expect(await chat.submission(stopped.id)).toMatchObject({ rejection: { kind: 'cancelled' } })

    const next = chat.send('Go on with old.', OLD)
    expect(await next.result).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(chat.agents).toHaveLength(2))
    await chat.finish(chat.agents[1]!, next.id)
    expect(chat.agents).toHaveLength(2)
  })

  it.each([
    [ADDED, 'Failed to set model: provider/added could not start.'],
    [ADDED, 'No API key for provider/added.'],
    // Orca's catalog does not list it either.
    ['provider/ghost', 'Unknown model: provider/ghost. Use ACP session/setModel instead.']
  ])('keeps the child when /model %s says %s', async (model, refusal) => {
    const chat = await openOmpChat(() => refusal)
    const first = chat.mail('Start on old.', OLD)
    expect(await first.result).toMatchObject({ ok: true })
    await chat.finish(chat.agents[0]!, first.id)

    const refused = chat.mail('Use another model.', model)
    expect(await refused.result).toMatchObject({ ok: true })
    await chat.rejected(refused.id)
    expect(chat.agents).toHaveLength(1)
    expect(chat.children[0]!.exited).toBe(false)
  })
})
