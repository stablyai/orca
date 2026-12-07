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
import { AcpScriptedAgent, tick } from '../process/testing/acp-scripted-agent.test-support'
import { ACP_UNKNOWN_WORK } from '../process/acp-relay-work-markers'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'
import {
  acpChildConfirmIdle,
  acpChildKeptLaunchOutgrown,
  acpChildRelayOpenWork
} from './acp-child-relay-open-work'
import type { AcpStructuredChild } from './children/acp-structured-child'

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
  await vi.waitFor(() =>
    expect(agent.frames.filter((frame) => frame.method === 'session/prompt')).toHaveLength(1)
  )
  const first = agent.frames.find((frame) => frame.method === 'session/prompt')!
  await eventually(async () => {
    expect(await rig.submission(send.id)).toMatchObject({ dispatchState: 'accepted' })
  })

  const finish = async () => {
    agent.reply(first, { stopReason: 'end_turn' })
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
                state: 'completed'
              })
            })
          ])
        }
      })
    })
  }
  return { adapter, agent, host: rig.host, finish }
}

describe('OMP idle confirmation and relay open work', () => {
  it('releases an idle OMP session with no background work and carries unknown work only while mid-turn', async () => {
    const chat = await openOmpChat()
    expect(chat.adapter.relayOpenWork(HOST_TEST_SESSION)).toEqual({
      task: [],
      subagent: [],
      [ACP_UNKNOWN_WORK]: [['async']]
    })

    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'sync-bash',
        name: 'bash',
        title: '$ ls',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'ls' }
      }
    })
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'sync-bash',
        status: 'completed',
        rawOutput: {
          content: [{ type: 'text', text: 'ok' }],
          details: { exitCode: 0, wallTimeMs: 12 }
        }
      }
    })
    // Historical replay of an earlier async job must not pin a fresh OMP process.
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      _meta: { isReplay: true },
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'old-async',
        status: 'completed',
        rawOutput: { details: { async: { state: 'running', jobId: 'stale-job', type: 'task' } } }
      }
    })
    await chat.finish()

    expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined()
    expect(chat.adapter.relayOpenWork(HOST_TEST_SESSION)).toEqual({ task: [], subagent: [] })

    await chat.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(false)
  })

  it('retains an OMP session with unconfirmed async tasks/services and releases it once settled', async () => {
    const chat = await openOmpChat()
    const toolUpdate = (update: Record<string, unknown>) =>
      chat.agent.notify('session/update', { sessionId: SESSION, update })

    // Batch task call with two spawns: settling only the primary job id must keep it protected.
    toolUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'batch-task',
      name: 'task',
      status: 'in_progress'
    })
    toolUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'batch-task',
      status: 'completed',
      rawOutput: {
        content: [{ type: 'text', text: 'started' }],
        details: {
          async: { state: 'running', jobId: 'job-1', type: 'task' },
          progress: [
            { id: 'a1', status: 'completed' },
            { id: 'a2', status: 'running' }
          ]
        }
      }
    })
    toolUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'svc-1',
      status: 'completed',
      rawOutput: {
        content: [{ type: 'text', text: 'dev: running' }],
        details: { service: { name: 'dev', state: 'running' } }
      }
    })
    await chat.finish()

    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('unknown')
    expect(chat.adapter.relayOpenWork(HOST_TEST_SESSION)).toEqual({
      task: [],
      subagent: [],
      [ACP_UNKNOWN_WORK]: [['async']]
    })
    await chat.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)

    toolUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'cancel-1',
      status: 'completed',
      rawOutput: { details: { op: 'cancel', cancelled: [{ id: 'job-1', status: 'cancelled' }] } }
    })
    await tick()
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('unknown')

    toolUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'wait-interrupted',
      status: 'completed',
      rawOutput: { details: { op: 'wait', jobs: [], interrupted: true } }
    })
    await tick()
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('unknown')

    // Unfiltered completed wait clears async jobs while keeping the running service protected.
    toolUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'wait-all',
      status: 'completed',
      rawInput: {},
      rawOutput: {
        details: {
          op: 'wait',
          jobs: [
            { id: 'job-1', status: 'cancelled' },
            { id: 'job-2', status: 'completed' }
          ]
        }
      }
    })
    await tick()
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('unknown')

    toolUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'svc-stop',
      status: 'completed',
      rawOutput: { details: { service: { name: 'dev', state: 'exited' } } }
    })
    await vi.waitFor(() => expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined())
    expect(chat.adapter.relayOpenWork(HOST_TEST_SESSION)).toEqual({ task: [], subagent: [] })

    await chat.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(false)
  })

  it('keeps a reattached OMP agent with carried unknown work and refreshes one without it', async () => {
    const makeKeptOmp = (unknown: string[], idleWork = new Set<string>()) => {
      const kept = {
        freshOwed: true,
        launchOutgrown: true as const,
        openWork: (group: string) => (group === ACP_UNKNOWN_WORK ? unknown : []),
        replaySettled: vi.fn(async () => {})
      }
      const raw = {
        ended: false,
        journalClosed: null,
        spec: { agent: 'omp' },
        connection: { exited: false, closed: false, kept },
        turns: { running: false },
        lane: {
          openTurnId: null,
          translator: {
            idleWork,
            backgroundTasks: { runningIds: [] },
            subagents: { openIds: [] },
            isSyntheticBackgroundTask: () => false,
            agentTurnCalls: () => null
          }
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests read only the helper's accessed fields
      return { child: raw as unknown as AcpStructuredChild, kept }
    }

    const busy = makeKeptOmp(['async'])
    expect(await acpChildConfirmIdle(busy.child)).toBe('unknown')
    expect(acpChildRelayOpenWork(busy.child)).toEqual({
      task: [],
      subagent: [],
      [ACP_UNKNOWN_WORK]: [['async']]
    })
    expect(await acpChildKeptLaunchOutgrown(busy.child, true, async () => false)).toBe(false)
    expect(busy.kept.replaySettled).not.toHaveBeenCalled()

    const clean = makeKeptOmp([])
    expect(acpChildConfirmIdle(clean.child)).toBeUndefined()
    expect(acpChildRelayOpenWork(clean.child)).toEqual({ task: [], subagent: [] })
    expect(await acpChildKeptLaunchOutgrown(clean.child, true, async () => false)).toBe(true)
    expect(clean.kept.replaySettled).toHaveBeenCalledOnce()
  })
})
