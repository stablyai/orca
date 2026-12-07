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
import {
  ProviderRelayDetachedCap,
  RELAY_DETACHED_CAP_MS
} from '../../daemon/provider-relay/provider-relay-detached-cap'
import { ProviderRelayIdleStop } from '../../daemon/provider-relay/provider-relay-idle-stop'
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

async function openOmpChat() {
  const spec = { ...acpLaunchSpecFor('omp')!, resumePreference: 'resume' as const }
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (request) =>
    agent.reply(request, {
      protocolVersion: 1,
      agentInfo: { name: 'omp', title: 'omp', version: '19.4.1' },
      agentCapabilities: { sessionCapabilities: { resume: {} } }
    })
  )
  agent.on('session/new', (request) => agent.reply(request, { sessionId: SESSION }))
  agent.on('session/resume', (request) => agent.reply(request, { sessionId: SESSION }))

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

  const send = rig.send('Run task.')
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
  return { adapter, host: rig.host, finish, waitForToolCall, startTool, completeTool }
}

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

  it('pins subagent and auto-backgrounded sessions and caps untracked OMP detaches under ProviderRelayDetachedCap', async () => {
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
      { openWork: { subagent: [] } },
      { openWork: { task: [['t1']], subagent: [] }, openWorkUntracked: true }
    ]) {
      const session = ompStub(untracked)
      expect(await acpChildConfirmIdle(session)).toBe('unknown')
      expect(await acpChildKeptLaunchOutgrown(session, true, async () => false)).toBe(false)
      expect(acpChildRelayOpenWork(session)).toBeNull()
    }
    const clean = ompStub({ openWork: { task: [], subagent: [] } })
    expect(acpChildConfirmIdle(clean)).toBeUndefined()
    expect(await acpChildKeptLaunchOutgrown(clean, true, async () => false)).toBe(true)
    expect(acpChildRelayOpenWork(clean)).toEqual({ task: [], subagent: [] })

    // Untracked OMP detach (`open: null`) leaves idle stop unarmed so the 24h detached cap stops it.
    vi.useFakeTimers()
    try {
      let now = 0
      const close = vi.fn(async () => {})
      const idle = new ProviderRelayIdleStop({
        attached: () => false,
        live: () => true,
        pendingCount: () => 0,
        unacked: () => [],
        stop: () => {}
      })
      const open = acpChildRelayOpenWork(taskSession)
      expect(open).toBeNull()
      idle.arm({ idleStopMs: 60_000, markers: [], ...(open ? { open } : {}) })
      expect(idle.tracking).toBe(false)
      const cap = new ProviderRelayDetachedCap(
        () => {},
        () => now
      )
      const relay = {
        relayId: 'omp-1',
        live: true,
        attachedClientId: null,
        idleStopPolicy: idle,
        stoppedBy: null,
        close
      }
      cap.detached(relay)
      now = RELAY_DETACHED_CAP_MS
      await vi.advanceTimersByTimeAsync(RELAY_DETACHED_CAP_MS)
      expect(relay.stoppedBy).toBe('cap')
      expect(close).toHaveBeenCalledTimes(1)
      cap.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})
