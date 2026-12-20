import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { agentSessionMessagePayload } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import type { StructuredAgentSessionRequestFailure } from '../../native-chat/agent-session-wire/observations/structured-agent-session-request-failures'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpStructuredSessionAdapter } from '../session/acp-structured-session-adapter'
import { acpStructuredAgentDefinition } from '../session/acp-structured-agent-definitions'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpAgentError } from '../transport/acp-errors'
import { acpPromptFailureEnding } from '../turns/acp-prompt-failure'
import { GROK_ACP_DIALECT } from './grok-dialect'

const EXHAUSTED = 'API error (status 402 Payment Required): Grok Build usage balance exhausted'
const RELATIVE = 'Request failed (402): Grok Build usage balance exhausted. Resets in 2d 3h.'
const RESET = NOW + 60_000
const BILLING = {
  config: {
    creditUsagePercent: 100,
    currentPeriod: {
      type: 'USAGE_PERIOD_TYPE_WEEKLY',
      start: new Date(RESET - 7 * 86_400_000).toISOString(),
      end: new Date(RESET).toISOString()
    }
  }
}

it('distinguishes Grok balance exhaustion from payment, sign-in and unrelated provider failures', () => {
  const ending = (data: unknown, code = -32603) =>
    acpPromptFailureEnding(GROK_ACP_DIALECT, new AcpAgentError(code, 'Internal error', data), NOW)
  expect(ending({ message: 'usage balance exhausted', http_status: 402 })).toMatchObject({
    stopReason: 'rate_limit',
    failureDetail: 'usage balance exhausted'
  })
  expect(ending(RELATIVE)).toMatchObject({ stopReason: 'rate_limit', failureDetail: RELATIVE })
  expect(ending({ message: 'Payment Required', http_status: 402 }).stopReason).toBe('error')
  expect(ending({ message: EXHAUSTED, http_status: 403 }).stopReason).toBe('error')
  expect(ending({ message: 'unrelated' })).toMatchObject({
    stopReason: 'error',
    failureDetail: 'unrelated'
  })
  expect(ending('usage balance exhausted').stopReason).toBe('error')
  expect(ending(EXHAUSTED, -32000).stopReason).toBe('error')
  expect(ending('Rate limited', -32003).stopReason).toBe('rate_limit')
})

it('keeps one limit through retry, turn completion and a generic late RPC failure', () => {
  const lane = new AcpTimelineTranslator({ sessionId: 's', dialect: GROK_ACP_DIALECT })
  const { promptId } = lane.openPrompt('m', NOW)
  lane.notification('_x.ai/queue/changed', { sessionId: 's', runningPromptId: promptId }, NOW)
  const events = [
    ...lane.notification(
      '_x.ai/session_notification',
      {
        sessionId: 's',
        update: {
          sessionUpdate: 'retry_state',
          type: 'failed',
          message: EXHAUSTED
        }
      },
      NOW
    ),
    ...lane.notification(
      '_x.ai/session/update',
      {
        sessionId: 's',
        update: {
          sessionUpdate: 'turn_completed',
          prompt_id: promptId,
          stop_reason: 'error',
          agent_result: EXHAUSTED
        }
      },
      NOW
    ),
    ...lane.notification(
      '_x.ai/session/prompt_complete',
      { sessionId: 's', promptId, stopReason: 'error', agentResult: EXHAUSTED },
      NOW
    ),
    ...lane.promptFailed('m', new AcpAgentError(-32603, 'Internal error'), NOW)
  ]
  expect(
    events.flatMap((e) =>
      e.type === 'item.update' && e.body.kind === 'status'
        ? [readAgentSessionFailureFact(e.body.failure)?.kind]
        : []
    )
  ).toEqual(['usageLimitReached'])
  expect(events.filter((e) => e.type === 'turn.end')).toMatchObject([{ outcome: 'failure' }])
  lane.dispose()
})

const disposals: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

async function openBackgroundChat(
  billing: unknown,
  options: {
    answerAfterReset?: boolean
    duplicateNotice?: boolean
    afterGeneric?: string
    earlyRetry?: boolean
    worker?: boolean
  } = {}
) {
  let clock = NOW
  const now = () => clock
  let created = 0
  const children: AcpScriptedAgent[] = []
  const start = () => {
    const agent = new AcpScriptedAgent()
    agent.on('initialize', (req) =>
      agent.reply(req, {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } }
      })
    )
    agent.on('session/new', (req) => agent.reply(req, { sessionId: `grok-${++created}` }))
    agent.on('session/resume', (req) => agent.reply(req, {}))
    if (options.answerAfterReset) {
      agent.on('session/prompt', (req) => {
        if (clock >= RESET) {
          agent.reply(req, { stopReason: 'end_turn' })
        }
      })
    }
    for (const method of ['_x.ai/subagent/cancel', '_x.ai/task/kill']) {
      agent.on(method, (req) => agent.fail(req, -32601, 'Method not found'))
    }
    if (billing !== undefined) {
      agent.on('_x.ai/billing', (req) =>
        billing === null ? agent.fail(req, -32601, 'Method not found') : agent.reply(req, billing)
      )
    }
    children.push(agent)
    return agent
  }
  const frames = (method: string) =>
    children.flatMap((child) => child.frames.filter((frame) => frame.method === method))
  const prompts = () => frames('session/prompt')
  const active = () => children.at(-1)!
  const spec = acpLaunchSpecFor('grok')!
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
  let chat: QueuedMessageTestRig
  let activeChild: FakeAcpChild
  const failures: StructuredAgentSessionRequestFailure[] = []
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    hasActiveWorkerDispatch: () => options.worker === true,
    resolveLaunch: launch,
    readLaunch: () => launch(),
    dataDirectory: tmpdir(),
    now,
    readProcessStartTime: async () => 1,
    connect: (input, options) => {
      activeChild = new FakeAcpChild(input, options, start())
      return activeChild
    },
    onDispatchSettledLate: (result) => chat?.host.settleLateDispatch(result),
    onEvent: (event) => chat?.host.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const attach = {
    provider: 'grok',
    agent: 'grok',
    providerHandle: undefined,
    accountHome: { variable: 'GROK_HOME', path: join(tmpdir(), 'grok-test') }
  } as const
  chat = await createQueuedMessageTestRig({
    now,
    onRequestFailure: (request) => failures.push(request),
    attach,
    hostDeps: { agents, adapter: router },
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    }
  })
  disposals.push(async () => {
    await chat.dispose()
    await router.closeAll()
    children.forEach((child) => child.close())
  })
  async function historyItems(sessionId: string) {
    const history = await chat.host.history({ sessionId, direction: 'tail' })
    if (!history.ok) {
      throw new Error('History refused')
    }
    return history.page.items
  }
  async function waitForQuota(sessionId: string) {
    await eventually(async () => {
      const items = await historyItems(sessionId)
      expect(
        items.some(
          ({ body }) => body.kind === 'status' && body.failure?.kind === 'usageLimitReached'
        )
      ).toBe(true)
    })
  }
  async function outcomes(sessionId: string) {
    return (await historyItems(sessionId)).flatMap((item) => {
      const turn = readAgentJournalTurn(item.body)
      return turn ? [turn.outcome] : []
    })
  }
  async function begin(index: number) {
    const sessionId = index === 1 ? SESSION : `session-${index}`
    if (index !== 1) {
      const params = hostTestAttachParams(null, {
        ...attach,
        envelope: {
          sessionId,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        },
        location: { ...HOST_TEST_LOCATION, workspaceId: `workspace-${index}` }
      })
      expect(await chat.host.attach(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
    }
    await chat.host.setSessionTabVisibility(sessionId, false, undefined, { background: true })
    const journal = (await chat.host.conversation(sessionId)).journal
    const { id, result } = chat.send('original', undefined, { sessionId })
    expect(await result).toMatchObject({ ok: true })
    await eventually(() => expect(prompts()).toHaveLength(index))
    const prompt = prompts()[index - 1]!
    const providerId = `grok-${index}`
    expect(prompt.params).toMatchObject({ sessionId: providerId })
    active().notify('_x.ai/queue/changed', {
      sessionId: providerId,
      runningPromptId: `prompt:${id}`
    })
    return { sessionId, journal, id, prompt, providerId }
  }
  async function run(index: number, limited: boolean) {
    const { sessionId, journal, id, prompt, providerId } = await begin(index)
    if (limited) {
      const message =
        options.afterGeneric ??
        (options.duplicateNotice || options.earlyRetry ? RELATIVE : EXHAUSTED)
      if (options.earlyRetry) {
        active().notify('_x.ai/session_notification', {
          sessionId: providerId,
          update: { sessionUpdate: 'retry_state', type: 'failed', message: EXHAUSTED }
        })
        await waitForQuota(sessionId)
        clock += 90
      }
      if (options.duplicateNotice || options.afterGeneric) {
        active().notify('_x.ai/session/update', {
          sessionId: providerId,
          update: {
            sessionUpdate: 'turn_completed',
            prompt_id: `prompt:${id}`,
            stop_reason: 'error',
            agent_result: options.afterGeneric ? 'Internal error' : message
          }
        })
        if (options.worker) {
          await eventually(async () => {
            const items = await historyItems(sessionId)
            expect(
              items.some(({ body }) => body.kind === 'status' && body.text === 'Internal error')
            ).toBe(true)
          })
          expect(failures).toEqual([])
          expect(await outcomes(sessionId)).toEqual([undefined])
        } else {
          await eventually(async () => expect(await outcomes(sessionId)).toEqual(['failure']))
        }
        if (options.afterGeneric) {
          expect(await journal.reads.usageLimitCut()).toBeNull()
        } else {
          expect(await journal.reads.usageLimitCut()).toMatchObject({
            resetsAt: NOW + 51 * 3_600_000
          })
        }
        clock += 90
      }
      const fail = () =>
        active().fail(prompt, -32603, 'Internal error', { message, http_status: 402 })
      if (billing === undefined) {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
          fail()
          await vi.advanceTimersByTimeAsync(10_000)
        } finally {
          vi.useRealTimers()
        }
      } else {
        fail()
      }
      await eventually(async () => expect(await outcomes(sessionId)).toEqual(['failure']))
      await eventually(async () =>
        expect(await journal.reads.usageLimitCut()).toMatchObject({
          chain: 0,
          turnEndedAt: options.earlyRetry || options.worker ? NOW + 90 : NOW
        })
      )
    } else {
      active().reply(prompt, { stopReason: 'end_turn' })
      await eventually(async () => expect(await outcomes(sessionId)).toEqual(['success']))
    }
    return journal
  }
  const tick = async (at: number) => {
    clock = at
    await chat.host.usageLimitContinue.tick()
  }
  return {
    chat,
    adapter,
    active,
    prompts,
    tick,
    frames,
    begin,
    run,
    outcomes,
    failures,
    historyItems,
    waitForQuota,
    exit: () => activeChild.exit()
  }
}

async function backgroundChat(...args: Parameters<typeof openBackgroundChat>) {
  const rig = await openBackgroundChat(...args)
  const { chat, run } = rig
  const journal = await run(1, true)
  const cut = await journal.reads.usageLimitCut()
  if (!cut) {
    throw new Error('Missing usage limit')
  }
  const manualContinue = () => {
    const body = hostTestMessage(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE)
    const fields = {
      body: agentSessionMessagePayload(body),
      usageLimitContinuationOfTurnItemId: cut.turnItemId
    }
    const envelope = chat.envelope(fields, 'agentSession.send', hostTestOperationId())
    return chat.host.send(QUEUED_RIG_CALLER, {
      envelope: {
        ...envelope,
        expectedRuntimeFence: chat.store.getRecord(SESSION)!.lease.runtimeFence
      },
      ...fields,
      body,
      userSend: true
    })
  }
  return { ...rig, journal, cut, manualContinue }
}

it('continues the original background chat once after its verified reset, then releases queued mail once', async () => {
  const { chat, active, prompts, journal, tick, frames, outcomes } = await backgroundChat(BILLING)
  expect(await journal.reads.usageLimitCut()).toMatchObject({ window: 'weekly', resetsAt: RESET })
  const mail = await chat.send('held mail', 'queue-if-active', {
    internal: true,
    from: { kind: 'agent', senders: [], orchestration: null }
  }).result
  if (!mail.ok || !('queued' in mail.value)) {
    throw new Error('Expected queued mail')
  }
  const card = mail.value.queued.messageId
  expect(await chat.queuePause()).toEqual({ reason: 'failed' })
  await tick(RESET - 1)
  expect(prompts()).toHaveLength(1)
  await tick(RESET + 20_000)
  await eventually(() => expect(prompts()).toHaveLength(2))
  expect(prompts()[1]!.params).toMatchObject({
    sessionId: 'grok-1',
    prompt: [{ type: 'text', text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }]
  })
  await tick(RESET + 40_000)
  expect(await chat.handoff(card)).toBeUndefined()
  active().reply(prompts()[1]!, { stopReason: 'end_turn' })
  await eventually(() => expect(prompts()).toHaveLength(3))
  expect(prompts()[2]!.params).toMatchObject({
    sessionId: 'grok-1',
    prompt: [{ type: 'text', text: 'held mail' }]
  })
  active().reply(prompts()[2]!, { stopReason: 'end_turn' })
  await eventually(async () =>
    expect(await outcomes(SESSION)).toEqual(['failure', 'success', 'success'])
  )
  await tick(RESET + 120_000)
  expect(await journal.reads.usageLimitCut()).toBeNull()
  expect(frames('session/new')).toHaveLength(1)
  expect(frames('_x.ai/billing')).toHaveLength(1)
  expect(prompts()).toHaveLength(3)
  expect(await chat.drafts()).toEqual([])
})

it('resumes just the six limited chats sharing a reset, each in its own session', async () => {
  const { run, tick, frames, prompts, journal, outcomes } = await backgroundChat(BILLING, {
    answerAfterReset: true
  })
  const journals = [journal]
  for (let i = 2; i <= 8; i++) {
    journals.push(await run(i, i <= 6))
  }
  await tick(RESET - 1)
  expect(prompts()).toHaveLength(8)
  for (const offset of [20_000, 30_000, 40_000, 50_000]) {
    await tick(RESET + offset)
  }
  await eventually(async () => {
    expect(prompts()).toHaveLength(14)
    for (const [index, j] of journals.entries()) {
      expect(await j.reads.usageLimitCut()).toBeNull()
      expect(await outcomes(index === 0 ? SESSION : `session-${index + 1}`)).toEqual(
        index < 6 ? ['failure', 'success'] : ['success']
      )
    }
  })
  await tick(RESET + 120_000)
  expect(frames('session/new')).toHaveLength(8)
  expect(frames('_x.ai/billing')).toHaveLength(6)
  const sent = prompts().map((frame) => frame.params)
  expect(sent).toHaveLength(14)
  for (let i = 1; i <= 6; i++) {
    expect(sent).toContainEqual(
      expect.objectContaining({
        sessionId: `grok-${i}`,
        prompt: [{ type: 'text', text: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }]
      })
    )
  }
})

it('keeps a manual continue when billing is unsupported and refuses a repeated click', async () => {
  const { chat, active, prompts, tick, cut, manualContinue, journal } = await backgroundChat(null)
  expect(cut.resetsAt).toBeUndefined()
  await tick(NOW + 7 * 86_400_000)
  expect(prompts()).toHaveLength(1)
  expect(await chat.host.readUsageLimitContinue(SESSION)).toBeUndefined()
  expect(await manualContinue()).toMatchObject({ ok: true })
  await eventually(() => expect(prompts()).toHaveLength(2))
  active().reply(prompts()[1]!, { stopReason: 'end_turn' })
  await eventually(async () => expect(await journal.reads.usageLimitCut()).toBeNull())
  expect(await manualContinue()).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'continuationSuperseded' } }
  })
  expect(prompts()).toHaveLength(2)
})

it('does not revive a cancelled background turn when its billing window rolls over', async () => {
  const { chat, tick, cut, prompts } = await backgroundChat(BILLING)
  await chat.host.usageLimitContinue.cancel({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt: RESET
  })
  await tick(RESET + 20_000)
  await tick(RESET + 120_000)
  expect(await chat.host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'cancelled' })
  expect(prompts()).toHaveLength(1)
})

it.each([
  { source: 'explicit wait', message: RELATIVE, billing: null, reset: NOW + 90 + 51 * 3_600_000 },
  { source: 'billing period', message: EXHAUSTED, billing: BILLING, reset: RESET }
])(
  'uses the late RPC $source when completion only reported an internal error',
  async ({ message, billing, reset }) => {
    const { chat, cut, tick, prompts, active, outcomes } = await backgroundChat(billing, {
      afterGeneric: message
    })
    expect(cut.resetsAt).toBe(reset)
    const history = await chat.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!history.ok) {
      throw new Error('History refused')
    }
    const diagnostics = history.page.items.flatMap(({ body }) =>
      body.kind === 'status' ? [readAgentSessionFailureFact(body.failure)] : []
    )
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        kind: 'usageLimitReached',
        detail: { audience: 'person', text: 'Internal error' }
      })
    )
    await tick(reset + 20_000)
    await eventually(() => expect(prompts()).toHaveLength(2))
    expect(prompts()[1]!.params).toMatchObject({ sessionId: 'grok-1' })
    active().reply(prompts()[1]!, { stopReason: 'end_turn' })
    await eventually(async () => expect(await outcomes(SESSION)).toEqual(['failure', 'success']))
  }
)

it.each([
  { source: 'an unknown reset', billing: null, expected: NOW + 90 + 51 * 3_600_000 },
  { source: 'a confirmed billing period', billing: BILLING, expected: RESET }
])('only fills a missing reset when a wait follows $source', async ({ billing, expected }) => {
  const { chat, cut } = await backgroundChat(billing, { earlyRetry: true })
  expect(cut.resetsAt).toBe(expected)
  expect(await chat.host.readUsageLimitContinue(SESSION)).toMatchObject({
    state: 'scheduled',
    resetsAt: expected
  })
})

it('reports only the refined failure for an active Grok worker', async () => {
  const { failures, cut, chat } = await backgroundChat(BILLING, {
    afterGeneric: EXHAUSTED,
    worker: true
  })
  await eventually(() => expect(failures).toHaveLength(1))
  expect(failures[0]).toMatchObject({ id: cut.turnItemId, outcome: 'failure' })
  expect(await failures[0]!.read()).toMatchObject({ quotaStop: { resetsAt: RESET } })
  expect(await chat.host.readUsageLimitContinue(SESSION)).toMatchObject({
    state: 'scheduled',
    resetsAt: RESET
  })
})

async function failureWithoutDetail(worker: boolean) {
  const rig = await openBackgroundChat(BILLING, { worker })
  const { id, providerId, prompt, journal } = await rig.begin(1)
  const promptId = `prompt:${id}`
  const agent = rig.active()
  agent.notify('_x.ai/session/update', {
    sessionId: providerId,
    update: { sessionUpdate: 'turn_completed', prompt_id: promptId, stop_reason: 'error' }
  })
  const expectOnlyNextPromptCanRecover = async () => {
    await eventually(async () => {
      const rows = await rig.historyItems(SESSION)
      const details = rows.flatMap(({ body }) =>
        body.kind === 'status' ? [body.failure?.detail?.text ?? body.text] : []
      )
      expect(details).toContain(RELATIVE)
    })
    expect(await journal.reads.usageLimitCut()).toBeNull()
    await rig.tick(NOW + 52 * 3_600_000)
    expect(rig.prompts()).toHaveLength(1)
    expect(rig.failures).toHaveLength(1)

    // A fresh prompt on the same connection can still schedule its own continuation.
    const next = rig.chat.send('new work')
    expect(await next.result).toMatchObject({ ok: true })
    await eventually(() => expect(rig.prompts()).toHaveLength(2))
    agent.notify('_x.ai/queue/changed', {
      sessionId: providerId,
      runningPromptId: `prompt:${next.id}`
    })
    agent.fail(rig.prompts()[1]!, -32603, 'Internal error', { message: RELATIVE, http_status: 402 })
    await eventually(async () =>
      expect(await journal.reads.usageLimitCut()).toMatchObject({ resetsAt: NOW + 103 * 3_600_000 })
    )
  }
  return { rig, agent, prompt, providerId, promptId, expectOnlyNextPromptCanRecover }
}

it('does not reschedule a worker from a separate completion after its failure was reported', async () => {
  const { rig, agent, prompt, providerId, promptId, expectOnlyNextPromptCanRecover } =
    await failureWithoutDetail(true)
  agent.reply(prompt, { stopReason: 'end_turn' })
  await eventually(() => expect(rig.failures).toHaveLength(1))
  expect(rig.failures[0]!.outcome).toBe('failure')
  const reported = await rig.failures[0]!.read()
  expect(reported).toMatchObject({ sessionId: SESSION })
  expect(reported).not.toHaveProperty('quotaStop')
  agent.notify('_x.ai/session/prompt_complete', {
    sessionId: providerId,
    promptId,
    stopReason: 'error',
    agentResult: RELATIVE
  })
  await expectOnlyNextPromptCanRecover()
  await eventually(() => expect(rig.failures).toHaveLength(2))
  expect(rig.failures[1]!.id).not.toBe(rig.failures[0]!.id)
})

it('honors Stop on the outstanding RPC after an ordinary failure closed its turn', async () => {
  const { rig, agent, prompt, expectOnlyNextPromptCanRecover } = await failureWithoutDetail(false)
  await eventually(async () => expect(await rig.outcomes(SESSION)).toEqual(['failure']))
  const fence = rig.chat.store.getRecord(SESSION)!.lease.runtimeFence
  expect(await rig.adapter.cancelTurn({ sessionId: SESSION, fence })).toMatchObject({
    cancelled: true
  })
  agent.fail(prompt, -32603, 'Internal error', { message: RELATIVE, http_status: 402 })
  await expectOnlyNextPromptCanRecover()
})

it('can resolve a balance error after Grok reported a generic rate limit', async () => {
  const rig = await openBackgroundChat(BILLING, { worker: true })
  const { id, providerId, prompt, journal } = await rig.begin(1)
  rig.active().notify('_x.ai/session/update', {
    sessionId: providerId,
    update: {
      sessionUpdate: 'turn_completed',
      prompt_id: `prompt:${id}`,
      stop_reason: 'rate_limit',
      agent_result: 'Internal error'
    }
  })
  await rig.waitForQuota(SESSION)
  expect(rig.frames('_x.ai/billing')).toHaveLength(0)
  rig.active().fail(prompt, -32603, 'Internal error', { message: EXHAUSTED, http_status: 402 })
  await eventually(async () => expect(await rig.outcomes(SESSION)).toEqual(['failure']))
  expect(await journal.reads.usageLimitCut()).toMatchObject({ resetsAt: RESET })
})

it('persists later output while billing is pending and reports the worker limit once', async () => {
  const rig = await openBackgroundChat(undefined, { worker: true })
  const { id, providerId, prompt } = await rig.begin(1)
  const agent = rig.active()
  agent.notify('_x.ai/session/update', {
    sessionId: providerId,
    update: {
      sessionUpdate: 'turn_completed',
      prompt_id: `prompt:${id}`,
      stop_reason: 'error',
      agent_result: EXHAUSTED
    }
  })
  await eventually(() => expect(rig.frames('_x.ai/billing')).toHaveLength(1))
  agent.notify('session/update', {
    sessionId: providerId,
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Saved the partial result.' }
    }
  })
  await eventually(async () => {
    await rig.chat.host.flushStreamedEvents(SESSION)
    const items = await rig.historyItems(SESSION)
    expect(
      items.some(
        ({ body }) =>
          body.kind === 'message' &&
          body.role === 'assistant' &&
          body.blocks.some(
            (block) => block.type === 'text' && block.text === 'Saved the partial result.'
          )
      )
    ).toBe(true)
  })
  expect(await rig.outcomes(SESSION)).toEqual([undefined])
  expect(rig.failures).toEqual([])
  agent.fail(prompt, -32603, 'Internal error', { message: EXHAUSTED, http_status: 402 })
  agent.reply(rig.frames('_x.ai/billing')[0]!, BILLING)
  await eventually(() => expect(rig.failures).toHaveLength(1))
  expect(await rig.failures[0]!.read()).toMatchObject({ quotaStop: { resetsAt: RESET } })
  expect(await rig.outcomes(SESSION)).toEqual(['failure'])
})

it('honors Stop when the first quota evidence is the prompt error itself', async () => {
  const rig = await openBackgroundChat(null, { worker: true })
  const { prompt, journal } = await rig.begin(1)
  await eventually(async () => expect(await rig.outcomes(SESSION)).toEqual([undefined]))
  const stop = rig.chat.stop()
  await eventually(() => expect(rig.frames('session/cancel')).toHaveLength(1))
  rig.active().fail(prompt, -32603, 'Internal error', { message: RELATIVE, http_status: 402 })
  expect(await stop).toMatchObject({ ok: true })
  await eventually(async () => expect(await rig.outcomes(SESSION)).toEqual(['cancellation']))
  expect(await journal.reads.usageLimitCut()).toBeNull()
  await rig.tick(NOW + 52 * 3_600_000)
  expect(rig.prompts()).toHaveLength(1)
  expect(rig.failures).toEqual([])
})

it('does not resume a stopped worker when Grok exits before answering the failed prompt', async () => {
  const rig = await openBackgroundChat(null, { worker: true })
  const { id, providerId, journal } = await rig.begin(1)
  rig.active().notify('_x.ai/session/update', {
    sessionId: providerId,
    update: {
      sessionUpdate: 'turn_completed',
      prompt_id: `prompt:${id}`,
      stop_reason: 'error',
      agent_result: RELATIVE
    }
  })
  await rig.waitForQuota(SESSION)
  expect(await rig.outcomes(SESSION)).toEqual([undefined])
  await rig.tick(NOW + 90)
  const stop = rig.chat.stop()
  await eventually(() => expect(rig.frames('session/cancel')).toHaveLength(1))
  rig.exit()
  expect(await stop).toMatchObject({ ok: true })
  await eventually(async () => expect(await rig.outcomes(SESSION)).toEqual(['cancellation']))
  expect(await journal.reads.usageLimitCut()).toBeNull()
  await rig.tick(NOW + 52 * 3_600_000)
  expect(rig.prompts()).toHaveLength(1)
  expect(rig.failures).toEqual([])
})

it('anchors the reset to the first notice even when the RPC repeats the wait later', async () => {
  const { chat, journal, tick, frames, prompts, cut } = await backgroundChat(null, {
    duplicateNotice: true
  })
  const resetsAt = NOW + 51 * 3_600_000
  await chat.host.flushStreamedEvents(SESSION)
  expect(await journal.reads.usageLimitCut()).toMatchObject({
    turnItemId: cut.turnItemId,
    resetsAt
  })
  expect(frames('_x.ai/billing')).toHaveLength(0)
  await chat.host.usageLimitContinue.cancel({
    sessionId: SESSION,
    turnItemId: cut.turnItemId,
    resetsAt
  })
  await tick(resetsAt + 20_000)
  expect(await chat.host.readUsageLimitContinue(SESSION)).toMatchObject({
    state: 'cancelled',
    resetsAt
  })
  expect(prompts()).toHaveLength(1)
})

it.each([
  ['billing timed out', undefined],
  ['unused balance', { config: { ...BILLING.config, creditUsagePercent: 42 } }],
  [
    'expired period',
    {
      config: {
        ...BILLING.config,
        currentPeriod: { ...BILLING.config.currentPeriod, end: new Date(NOW - 1).toISOString() }
      }
    }
  ],
  [
    'future period',
    {
      config: {
        ...BILLING.config,
        currentPeriod: { ...BILLING.config.currentPeriod, start: new Date(NOW + 1).toISOString() }
      }
    }
  ],
  [
    'invalid date',
    {
      config: {
        ...BILLING.config,
        currentPeriod: { ...BILLING.config.currentPeriod, end: 'not a date' }
      }
    }
  ]
])('never schedules a continue on unreliable evidence (%s)', async (_name, billing) => {
  const { prompts, tick, cut } = await backgroundChat(billing)
  expect(cut.resetsAt).toBeUndefined()
  await tick(RESET + 20_000)
  expect(prompts()).toHaveLength(1)
})
