import {
  batchRequest,
  queueBatchCards
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queue-batch.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { OMP_ACP_DIALECT } from '../acp-dialects/omp-dialect'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { AcpKeptSession } from '../process/acp-kept-session'
import { AcpRelayTurns } from '../process/acp-relay-turns'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpPendingCalls } from '../transport/acp-pending-calls'
import {
  acpChildConfirmIdle,
  acpChildKeptLaunchOutgrown,
  acpChildRelayOpenWork
} from './acp-child-relay-open-work'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const SESSION = 'native-session'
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

async function openOmpChat(steering = false, launchModel?: string) {
  const spec = { ...acpLaunchSpecFor('omp')!, resumePreference: 'resume' as const }
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (request) =>
    agent.reply(request, {
      protocolVersion: 1,
      ...(steering ? { _meta: { steering: { supported: true } } } : {}),
      agentInfo: { name: 'omp', title: 'omp', version: '19.4.1' },
      agentCapabilities: { sessionCapabilities: { resume: {} } }
    })
  )
  const models = { currentModelId: 'm', availableModels: [{ modelId: 'm', name: 'M' }] }
  agent.on('session/new', (request) =>
    agent.reply(request, {
      sessionId: SESSION,
      ...(steering ? { models } : {}),
      ...(launchModel ? { configOptions: ompConfig('p/a', 'low') } : {})
    })
  )
  agent.on('session/resume', (request) => agent.reply(request, { sessionId: SESSION }))

  const launch = async () => ({
    spec,
    command: spec.command,
    launchModel,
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
    readLaunch: launch,
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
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
      provider: 'omp',
      agent: 'omp',
      providerHandle: undefined,
      accountHome: { variable: 'PI_CODING_AGENT_DIR', path: join(tmpdir(), 'agent-account') }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agent.close()
  })

  const send = launchModel
    ? rig.send('/switch', undefined, { carried: { model: launchModel, effort: 'low' } })
    : rig.send('Run task.')
  expect(await send.result).toMatchObject({ ok: true })
  await eventually(async () => {
    expect(agent.frames.filter((frame) => frame.method === 'session/prompt')).toHaveLength(1)
  })
  const first = agent.frames.find((frame) => frame.method === 'session/prompt')!
  await eventually(async () => {
    expect(await rig.submission(send.id)).toMatchObject({ dispatchState: 'accepted' })
  })

  const waitForItem = (body: Record<string, unknown>) =>
    eventually(async () => {
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({ body: expect.objectContaining(body) })
          ])
        }
      })
    })
  const toolUpdate = (update: Record<string, unknown>, meta?: Record<string, unknown>) =>
    agent.notify('session/update', { sessionId: SESSION, ...(meta ? { _meta: meta } : {}), update })
  const startTool = (toolCallId: string, name: string, rawInput?: Record<string, unknown>) =>
    toolUpdate({
      sessionUpdate: 'tool_call',
      toolCallId,
      name,
      title: name,
      status: 'in_progress',
      ...(rawInput ? { rawInput } : {})
    })
  const completeTool = (
    toolCallId: string,
    rawOutput: Record<string, unknown>,
    meta?: Record<string, unknown>
  ) =>
    toolUpdate(
      { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed', rawOutput },
      meta
    )
  const finish = async () => {
    agent.reply(first, { stopReason: 'end_turn' })
    await waitForItem({
      kind: 'turn',
      userItemId: agentJournalSubmissionKey(send.id),
      state: 'completed'
    })
  }
  const waitForToolCall = (callId: string) =>
    waitForItem({ kind: 'tool-call', callId, state: 'completed' })
  return { rig, agent, adapter, host: rig.host, finish, waitForToolCall, startTool, completeTool }
}

it('follows an OMP command switch on the next send without losing a later picker choice', async () => {
  const { rig, agent, host, finish } = await openOmpChat(false, '@fast:low')
  const saved = () => rig.store.getRecord(HOST_TEST_SESSION)?.options
  const report = (model: string, effort: string) =>
    agent.notify('session/update', {
      sessionId: SESSION,
      update: { sessionUpdate: 'config_option_update', configOptions: ompConfig(model, effort) }
    })
  expect(saved()).toMatchObject({ model: '@fast:low', effort: 'low' })
  report('p/a', 'low')
  await host.readOptions(HOST_TEST_SESSION)
  expect(saved()?.model).toBe('@fast:low')
  report('p/b', 'low')
  report('p/b', 'high')
  await finish()
  expect(saved()).toMatchObject({ model: 'p/b', effort: 'high' })
  expect(await host.readOptions(HOST_TEST_SESSION)).toMatchObject({
    current: { model: 'p/b', effort: 'high' }
  })
  expect(await rig.send('Next').result).toMatchObject({ ok: true })
  await eventually(() => {
    expect(agent.frames.findLast((f) => f.method === 'session/prompt')?.params).toMatchObject({
      prompt: [{ type: 'text', text: 'Next' }]
    })
  })
  report('p/a', 'low')
  await host.readOptions(HOST_TEST_SESSION)
  expect(saved()).toMatchObject({ model: 'p/b', effort: 'high' })
  const pick = { key: 'model', value: 'p/c' }
  expect(
    await host.setOption(QUEUED_RIG_CALLER, {
      envelope: rig.envelope(pick, 'agentSession.setOption', hostTestOperationId()),
      ...pick
    })
  ).toMatchObject({ ok: true })
  report('p/b', 'high')
  await host.readOptions(HOST_TEST_SESSION)
  expect(saved()?.model).toBe('p/c')
})

describe('OMP idle confirmation and relay open work', () => {
  it('releases an idle OMP session with no background work and detaches untracked while mid-turn', async () => {
    const chat = await openOmpChat()
    expect(chat.adapter.relayOpenWork(HOST_TEST_SESSION)).toBeNull()

    chat.startTool('sync-bash', 'bash', { command: 'ls' })
    chat.completeTool('sync-bash', {
      content: [{ type: 'text', text: 'ok' }],
      details: { exitCode: 0, wallTimeMs: 12 }
    })
    // Historical replay of an earlier async job must not pin a fresh OMP process.
    chat.completeTool(
      'old-async',
      { details: { async: { state: 'running', jobId: 'stale-job', type: 'task' } } },
      { isReplay: true }
    )
    await chat.finish()

    expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined()
    expect(chat.adapter.relayOpenWork(HOST_TEST_SESSION)).toEqual({ task: [], subagent: [] })
    await chat.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(false)
  })

  it('retains an OMP session with unconfirmed async jobs/services and releases it once settled', async () => {
    const chat = await openOmpChat()

    chat.startTool('async-bash', 'bash', { command: 'sleep 10', async: true })
    chat.completeTool('async-bash', {
      details: { async: { state: 'running', jobId: 'job-1', type: 'bash' } }
    })
    chat.startTool('async-call', 'bash', { command: 'sleep 20', async: true })
    chat.completeTool('async-call', { content: [{ type: 'text', text: 'started' }] })
    chat.completeTool('svc-1', { details: { service: { name: 'dev', state: 'running' } } })
    await chat.finish()

    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('unknown')
    expect(chat.adapter.relayOpenWork(HOST_TEST_SESSION)).toBeNull()
    await chat.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)

    // OMP 18.10+ cancel arrives nested under details.proc; `async-call` + service keep it protected.
    chat.completeTool('cancel-1', {
      details: {
        proc: { op: 'cancel', jobs: [], cancelled: [{ id: 'job-1', status: 'cancelled' }] }
      }
    })
    await chat.waitForToolCall('cancel-1')
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('unknown')

    chat.completeTool('wait-interrupted', { details: { op: 'wait', jobs: [], interrupted: true } })
    await chat.waitForToolCall('wait-interrupted')
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('unknown')

    // Unfiltered completed wait clears async jobs/calls while keeping the running service protected.
    chat.startTool('wait-all', 'wait', {})
    chat.completeTool('wait-all', {
      details: { op: 'wait', jobs: [{ id: 'job-1', status: 'cancelled' }] }
    })
    await chat.waitForToolCall('wait-all')
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('unknown')

    // OMP 19.4+ service stop arrives nested under details.proc with UnitSnapshot `key`.
    chat.completeTool('svc-stop', {
      details: { proc: { action: 'stop', daemon: { key: 'dev', id: 'u1', state: 'exited' } } }
    })
    await eventually(async () => {
      expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined()
    })
    expect(chat.adapter.relayOpenWork(HOST_TEST_SESSION)).toEqual({ task: [], subagent: [] })
    await chat.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(false)
  })

  it('pins subagent and auto-backgrounded sessions and detaches untracked kept OMP relays as null', async () => {
    const ompStub = (
      attachResult: Record<string, unknown> | null,
      translator = new AcpTimelineTranslator({ sessionId: SESSION, dialect: OMP_ACP_DIALECT })
    ) => {
      const kept = attachResult
        ? new AcpKeptSession(
            {
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal kept child stub.
              child: {
                kept: { at: () => [], drop: () => {} },
                replayAcked: () => true,
                attachResult
              } as never,
              turns: new AcpRelayTurns(),
              freshOwed: true
            },
            new AcpPendingCalls(() => undefined),
            () => {}
          )
        : null
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ready OMP session stub.
      return {
        spec: { agent: 'omp' },
        ended: false,
        journalClosed: null,
        connection: { exited: false, closed: false, kept },
        turns: { running: false },
        lane: { openTurnId: null, translator }
      } as unknown as Parameters<typeof acpChildRelayOpenWork>[0]
    }

    // Auto-backgrounded bash call still registers its running async job key before early return.
    const bgTranslator = new AcpTimelineTranslator({ sessionId: SESSION, dialect: OMP_ACP_DIALECT })
    bgTranslator.ownership.tools.restateBackgrounded({ taskId: 'bg-1', parentToolUseId: 'bg-1' })
    bgTranslator.notification(
      'session/update',
      {
        sessionId: SESSION,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'bg-1',
          status: 'completed',
          rawOutput: { details: { async: { state: 'running', jobId: 'job-bg', type: 'bash' } } }
        }
      },
      1
    )
    expect(bgTranslator.idleWork.size).toBe(1)

    // Once a session spawns a subagent, it stays fail-closed even after `wait`.
    const taskTranslator = new AcpTimelineTranslator({
      sessionId: SESSION,
      dialect: OMP_ACP_DIALECT
    })
    taskTranslator.notification(
      'session/update',
      {
        sessionId: SESSION,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 't1',
          name: 'task',
          title: 'task',
          status: 'in_progress'
        }
      },
      1
    )
    taskTranslator.notification(
      'session/update',
      {
        sessionId: SESSION,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 't1',
          status: 'completed',
          rawOutput: { details: { results: [{ id: 'a1' }] } }
        }
      },
      2
    )
    taskTranslator.notification(
      'session/update',
      {
        sessionId: SESSION,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'w1',
          status: 'completed',
          rawInput: {},
          rawOutput: { details: { op: 'wait', jobs: [], agents: [] } }
        }
      },
      3
    )
    const taskSession = ompStub(null, taskTranslator)
    expect(await acpChildConfirmIdle(taskSession)).toBe('unknown')
    expect(acpChildRelayOpenWork(taskSession)).toBeNull()

    for (const untracked of [
      {},
      { openWork: { subagent: [] }, openWorkTracked: true },
      { openWork: { task: [['t1']], subagent: [] } }
    ]) {
      const session = ompStub(untracked)
      expect(await acpChildConfirmIdle(session)).toBe('unknown')
      expect(await acpChildKeptLaunchOutgrown(session, true, async () => false)).toBe(false)
      expect(acpChildRelayOpenWork(session)).toBeNull()
    }
    const clean = ompStub({ openWork: { task: [], subagent: [] }, openWorkTracked: true })
    expect(acpChildConfirmIdle(clean)).toBeUndefined()
    expect(await acpChildKeptLaunchOutgrown(clean, true, async () => false)).toBe(true)
    expect(acpChildRelayOpenWork(clean)).toEqual({ task: [], subagent: [] })
  })
})

it.each(['before', 'after', 'failed', 'model'])(
  'returns live OMP cards without fallback on %s',
  async (scenario) => {
    const { rig, agent, finish } = await openOmpChat(true)
    const model = scenario === 'model'
    agent.on('session/set_model', (r) =>
      agent.fail(r, -32603, 'Unknown model', { details: 'Unknown ACP model: other' })
    )
    const messageIds = [hostTestOperationId(), hostTestOperationId()]
    const options = model ? { options: { model: 'other' } } : {}
    const { page, revision } = await queueBatchCards(rig, messageIds, options)
    const turn = page.items.find((i) => i.body.kind === 'turn')?.body
    if (turn?.kind !== 'turn') {
      throw new Error('missing turn')
    }
    const id = hostTestOperationId()
    expect(
      await batchRequest(rig, { liveTurnId: turn.turnId, revision, messageIds }, id)()
    ).toMatchObject({ ok: true })
    const extension = () => agent.frames.find((f) => f.method === '_session/steering')
    if (!model) {
      await eventually(() => expect(extension()).toBeDefined())
      if (scenario === 'after') {
        await finish()
      }
      agent.reply(extension()!, { outcome: scenario === 'failed' ? 'failed' : 'promptRequired' })
      if (scenario === 'before') {
        await finish()
      }
    }
    await eventually(async () =>
      expect(await rig.drafts()).toEqual(
        messageIds.map((messageId) => ({ messageId, state: 'returned' }))
      )
    )
    expect(await rig.submission(id)).toMatchObject({ rejection: { neverReachedAgent: true } })
    expect(
      agent.frames.filter((f) => f.method === 'session/cancel' || f.method === 'session/prompt')
    ).toHaveLength(1)
    if (model) {
      expect(agent.frames.some((f) => f.method === 'session/set_model')).toBe(true)
    }
  }
)
