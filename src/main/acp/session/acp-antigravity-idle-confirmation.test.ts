import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { CURSOR_LAUNCH_SPEC } from '../../cursor/cursor-acp-launch-spec'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent, tick } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const PROMPT = 'session/prompt'
const SESSION = 'antigravity-idle-session'
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

async function openAntigravityChat(now?: () => number) {
  const spec = {
    ...CURSOR_LAUNCH_SPEC,
    dialect: ANTIGRAVITY_ACP_DIALECT,
    resumePreference: 'resume' as const
  }
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (req) =>
    agent.reply(req, {
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { resume: {} } }
    })
  )
  agent.on('session/new', (req) => agent.reply(req, { sessionId: SESSION }))
  agent.on('session/resume', (req) => agent.reply(req, { sessionId: SESSION }))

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
  let host: StructuredAgentSessionHost | undefined
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: () => launch(),
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 4_000,
    ...(now ? { now } : {}),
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
      provider: 'cursor',
      agent: 'cursor',
      providerHandle: undefined,
      accountHome: { variable: 'CURSOR_CONFIG_DIR', path: join(tmpdir(), 'agent-account') }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agent.close()
  })

  const sent = rig.send('Run background work.')
  expect(await sent.result).toMatchObject({ ok: true })
  await vi.waitFor(() =>
    expect(agent.frames.filter((frame) => frame.method === PROMPT)).toHaveLength(1)
  )
  const prompt = agent.frames.find((frame) => frame.method === PROMPT)!

  const finish = async (stopReason = 'end_turn') => {
    agent.reply(prompt, { stopReason })
    await eventually(async () => {
      expect(adapter.holdsDispatch(HOST_TEST_SESSION)).toBe(false)
    })
  }

  return { agent, adapter, finish }
}

describe('Antigravity ACP idle confirmation', () => {
  it('keeps the agent busy while a backgrounded run_command task runs after end_turn and releases it when finished', async () => {
    const chat = await openAntigravityChat()
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'bg-cmd',
        name: 'run_command',
        title: 'npm run build',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { CommandLine: 'npm run build', WaitMsBeforeAsync: 500 }
      }
    })
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'bg-cmd',
        name: 'run_command',
        kind: 'execute',
        status: 'completed',
        content: [
          {
            type: 'content',
            content: {
              type: 'text',
              text: 'Tool is running as a background task with task id: conv-1/task-20\nTask logs are available at: file:///tmp/task-20.log'
            }
          }
        ]
      }
    })
    await chat.finish()
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('busy')
    expect(chat.adapter.relayOpenWork(HOST_TEST_SESSION)?.task).toContainEqual(['conv-1/task-20'])

    // Periodic heartbeat notification must keep the task active.
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'user_message_chunk',
        content: {
          type: 'text',
          text: '<SYSTEM_MESSAGE>\n[Message] sender=conv-1/task-20 content=Background command is still running after 60s: npm run build\n</SYSTEM_MESSAGE>'
        }
      }
    })
    await tick()
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('busy')

    // Ordinary user prompt quoting a finished-task line must not settle the active task.
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'user_message_chunk',
        content: {
          type: 'text',
          text: 'Did Task id "conv-1/task-20" finished appear in the build log?'
        }
      }
    })
    await tick()
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('busy')

    // Completion wakeup settles the background task and allows idle eviction.
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'user_message_chunk',
        content: {
          type: 'text',
          text: '<SYSTEM_MESSAGE>\n[Message] sender=conv-1/task-20 content=Task id "conv-1/task-20" finished with result:\nCommand exited with code 0.\n</SYSTEM_MESSAGE>'
        }
      }
    })
    await vi.waitFor(() => expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined())
  })

  it('keeps the agent busy while a one-shot schedule timer is pending and releases it after expiry', async () => {
    let clock = 1_000_000
    const chat = await openAntigravityChat(() => clock)
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'sched-timer',
        name: 'schedule',
        title: 'Schedule',
        kind: 'other',
        status: 'in_progress',
        rawInput: { DurationSeconds: 1800, Prompt: 'Check CI status' }
      }
    })
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'sched-timer',
        name: 'schedule',
        kind: 'other',
        status: 'completed',
        content: [
          {
            type: 'content',
            content: {
              type: 'text',
              text: 'Tool is running as a background task with task id: conv-1/task-31'
            }
          }
        ]
      }
    })
    await chat.finish()
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('busy')

    // Still active 25 minutes later (past the normal 15-minute idle threshold).
    clock += 25 * 60_000
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('busy')

    // Expired after DurationSeconds + 60s grace.
    clock += 7 * 60_000
    expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined()
  })

  it('keeps the agent busy for a recurring schedule cron until manage_task cancels it', async () => {
    let clock = 1_000_000
    const chat = await openAntigravityChat(() => clock)
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'sched-cron',
        name: 'schedule',
        title: 'Schedule',
        kind: 'other',
        status: 'in_progress',
        rawInput: { CronExpression: '*/15 * * * *', Prompt: 'Poll deployment' }
      }
    })
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'sched-cron',
        name: 'schedule',
        kind: 'other',
        status: 'completed',
        content: [
          {
            type: 'content',
            content: {
              type: 'text',
              text: 'Tool is running as a background task with task id: conv-1/task-42'
            }
          }
        ]
      }
    })
    await chat.finish()

    // Recurring cron remains busy hours later.
    clock += 4 * 60 * 60_000
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('busy')

    // Cancelling via manage_task releases the session for idle eviction.
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'kill-cron',
        name: 'manage_task',
        title: 'Manage task',
        kind: 'other',
        status: 'in_progress',
        rawInput: { Action: 'kill', TaskId: 'conv-1/task-42' }
      }
    })
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'kill-cron',
        name: 'manage_task',
        kind: 'other',
        status: 'completed',
        content: [
          { type: 'content', content: { type: 'text', text: 'Killed task conv-1/task-42' } }
        ]
      }
    })
    await vi.waitFor(() => expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined())
  })

  it('keeps the agent busy when a mid-turn handed-off command reports its task id only in rawOutput.combinedOutput', async () => {
    const chat = await openAntigravityChat()
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'bg-handoff-raw',
        name: 'run_command',
        title: 'npm run build',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { CommandLine: 'npm run build', WaitMsBeforeAsync: 500 }
      }
    })
    // Planner narration hands the running execute call off mid-turn.
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Started build in background.' }
      }
    })
    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'bg-handoff-raw',
        kind: 'execute',
        status: 'completed',
        rawOutput: {
          combinedOutput:
            'Tool is running as a background task with task id: conv-1/task-55\nTask logs are available at: file:///tmp/task-55.log',
          exitCode: 0
        }
      }
    })
    await chat.finish()
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('busy')
    expect(chat.adapter.relayOpenWork(HOST_TEST_SESSION)?.task).toContainEqual(['conv-1/task-55'])

    chat.agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'user_message_chunk',
        content: {
          type: 'text',
          text: '<SYSTEM_MESSAGE>\n[Message] sender=conv-1/task-55 content=Task id "conv-1/task-55" finished with result:\nCommand exited with code 0.\n</SYSTEM_MESSAGE>'
        }
      }
    })
    await vi.waitFor(() => expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined())
  })
})
