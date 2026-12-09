import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { antigravityHostAccountHome } from '../../antigravity/antigravity-host-acp'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const PROMPT = 'session/prompt'
const CANCEL = 'session/cancel'
const SESSION = 'native-session'
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

async function openAntigravityChat() {
  const spec = {
    ...ANTIGRAVITY_LAUNCH_SPEC,
    privateTempDirectory: undefined,
    launchGate: undefined,
    launchAccount: undefined,
    hostBackend: undefined,
    observeChildSessions: undefined,
    conversationBackend: undefined,
    permissionModeConfig: undefined,
    authMethod: undefined,
    authMethodBeforeSession: undefined,
    resumePreference: 'resume' as const
  }
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (request) =>
    agent.reply(request, {
      protocolVersion: 1,
      agentInfo: { name: 'agy', version: '1.5.27' },
      agentCapabilities: { sessionCapabilities: { resume: {} } }
    })
  )
  agent.on('authenticate', (request) => agent.reply(request, {}))
  agent.on('session/new', (request) => agent.reply(request, { sessionId: SESSION }))
  agent.on('session/resume', (request) => agent.reply(request, { sessionId: SESSION }))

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
    resume: input?.identity?.providerHandle?.nativeId
      ? {
          sessionId: input.identity.providerHandle.nativeId,
          key: input.identity.providerHandle.nativeId,
          mayBeUnsaved: async () => false,
          lossKeys: []
        }
      : null
  })

  let host: StructuredAgentSessionHost | undefined
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: () => launch(),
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
      provider: 'antigravity',
      agent: 'antigravity',
      providerHandle: undefined,
      accountHome: antigravityHostAccountHome(tmpdir())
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

  const waitForIdleJournal = () =>
    eventually(async () => {
      expect((await rig.host.currentWork(HOST_TEST_SESSION))?.working()).toBe(false)
    })

  const waitForToolCall = (callId: string) =>
    eventually(async () => {
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({
              body: expect.objectContaining({ kind: 'tool-call', callId })
            })
          ])
        }
      })
    })

  const finish = async (stopReason: 'end_turn' | 'cancelled' = 'end_turn') => {
    agent.reply(first, { stopReason })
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

  const notify = (update: Record<string, unknown>) =>
    agent.notify('session/update', { sessionId: SESSION, update })

  return {
    agent,
    adapter,
    rig,
    first,
    request,
    finish,
    notify,
    waitForIdleJournal,
    waitForToolCall
  }
}

describe('Antigravity ACP idle confirmation', () => {
  it('holds background commands and schedules across non-cancel turn errors and releases on completion without pinning foreground calls', async () => {
    const chat = await openAntigravityChat()
    chat.notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'bg-cmd',
      name: 'run_command',
      title: 'sleep 600',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { CommandLine: 'sleep 600', WaitMsBeforeAsync: 500 }
    })
    chat.notify({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Started in background.' }
    })
    chat.notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'bg-sched',
      name: 'schedule',
      title: 'Run schedule',
      kind: 'other',
      status: 'in_progress',
      rawInput: { DurationSeconds: 600, Prompt: 'Check build' }
    })
    chat.notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'sync-read',
      name: 'read_file',
      title: 'Read README.md',
      kind: 'read',
      status: 'in_progress',
      rawInput: { Path: '/tmp/README.md' }
    })
    chat.notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'fg-cmd',
      name: 'run_command',
      title: 'git status',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { CommandLine: 'git status' }
    })
    chat.agent.fail(chat.first, -32603, 'transient provider error')
    await chat.waitForIdleJournal()

    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('unknown')
    await chat.rig.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)

    chat.notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'bg-cmd',
      status: 'completed',
      rawOutput: { exit_code: 0 }
    })
    await eventually(async () => {
      const history = await chat.rig.host.history({
        sessionId: HOST_TEST_SESSION,
        direction: 'tail'
      })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({
              body: expect.objectContaining({
                blocks: expect.arrayContaining([
                  expect.objectContaining({
                    type: 'background-task',
                    taskId: 'bg-cmd',
                    state: 'done'
                  })
                ])
              })
            })
          ])
        }
      })
    })
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('unknown')

    chat.notify({ sessionUpdate: 'tool_call_update', toolCallId: 'bg-sched', status: 'completed' })
    await vi.waitFor(() => expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined())
    await chat.rig.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(false)
  })

  it('tracks early schedules and approval-gated commands on live registered children without pinning orphans or pending calls', async () => {
    const chat = await openAntigravityChat()
    await chat.finish()

    // Unregistered prefixed child call must never pin while unregistered.
    const unknownChild = '99999999-2222-3333-4444-555555555555'
    chat.notify({
      sessionUpdate: 'tool_call',
      toolCallId: `${unknownChild}:sched-orphan`,
      name: 'schedule',
      title: 'Run schedule',
      kind: 'other',
      status: 'in_progress',
      rawInput: { CronExpression: '*/5 * * * *', Prompt: 'Orphan' }
    })
    await chat.waitForToolCall(`${unknownChild}:sched-orphan`)
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined()

    // A child schedule arriving before observer registration activates as soon as the child registers.
    const childId = '11111111-2222-3333-4444-555555555555'
    chat.notify({
      sessionUpdate: 'tool_call',
      toolCallId: `${childId}:sched-early`,
      name: 'schedule',
      title: 'Run schedule',
      kind: 'other',
      status: 'in_progress',
      rawInput: { CronExpression: '*/5 * * * *', Prompt: 'Watch' }
    })
    await chat.waitForToolCall(`${childId}:sched-early`)
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined()

    chat.agent.notify('antigravity/session/child_update', {
      type: 'status',
      rootSessionId: SESSION,
      childSessionId: childId,
      label: 'Monitor',
      state: 'idle'
    })
    await vi.waitFor(async () =>
      expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('busy')
    )
    chat.notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: `${childId}:sched-early`,
      status: 'completed'
    })
    await vi.waitFor(() => expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined())

    // Sync read_file and status-less updates on a pending approval command must not pin the parent.
    chat.notify({
      sessionUpdate: 'tool_call',
      toolCallId: `${childId}:read-1`,
      name: 'read_file',
      title: 'Read file',
      kind: 'read',
      status: 'in_progress',
      rawInput: { Path: '/tmp/a.txt' }
    })
    await chat.waitForToolCall(`${childId}:read-1`)
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined()

    chat.notify({
      sessionUpdate: 'tool_call',
      toolCallId: `${childId}:cmd-1`,
      name: 'run_command',
      title: 'sleep 600',
      kind: 'execute',
      status: 'pending',
      rawInput: { CommandLine: 'sleep 600' }
    })
    await chat.waitForToolCall(`${childId}:cmd-1`)
    chat.notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: `${childId}:cmd-1`,
      rawInput: { CommandLine: 'sleep 601' }
    })
    await eventually(async () => {
      const history = await chat.rig.host.history({
        sessionId: HOST_TEST_SESSION,
        direction: 'tail'
      })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({
              body: expect.objectContaining({
                kind: 'tool-call',
                callId: `${childId}:cmd-1`,
                input: { command: 'sleep 601' }
              })
            })
          ])
        }
      })
    })
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined()

    // Once approved (in_progress without repeating kind), the child command protects the parent.
    chat.notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: `${childId}:cmd-1`,
      status: 'in_progress'
    })
    await vi.waitFor(async () =>
      expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('busy')
    )

    // Heavy churn from distinct unregistered child IDs must never evict a registered child's call.
    for (let i = 0; i < 130; i += 1) {
      const orphanId = `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`
      chat.notify({
        sessionUpdate: 'tool_call',
        toolCallId: `${orphanId}:sched`,
        name: 'schedule',
        title: 'Run schedule',
        kind: 'other',
        status: 'in_progress'
      })
    }
    await chat.waitForToolCall('00000000-0000-0000-0000-000000000129:sched')
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('busy')

    // Cancelling an unrelated root prompt (e.g. permission-card Cancel) must not drop protection
    // for a still-live child.
    const rootSend = chat.rig.send('Check something else.')
    expect(await rootSend.result).toMatchObject({ ok: true })
    const rootPrompt = await chat.request(PROMPT, 1)
    await chat.adapter.cancelTurn({
      sessionId: HOST_TEST_SESSION,
      fence: 1,
      prompt: { itemId: 'perm-1' }
    })
    await chat.request(CANCEL)
    chat.agent.reply(rootPrompt, { stopReason: 'cancelled' })
    await chat.waitForIdleJournal()
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('busy')
    await chat.rig.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)

    // Ending the child clears any orphaned active child call so it never pins the parent.
    chat.agent.notify('antigravity/session/child_update', {
      type: 'status',
      rootSessionId: SESSION,
      childSessionId: childId,
      state: 'completed'
    })
    await vi.waitFor(() => expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined())
    await chat.rig.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(false)
  })
})
