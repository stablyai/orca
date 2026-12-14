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
  vi.unstubAllEnvs()
})

async function openAntigravityChat(launchEnvironment?: {
  env: Record<string, string>
  envToDelete: string[]
}) {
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
    env: launchEnvironment?.env ?? {},
    envToDelete: launchEnvironment?.envToDelete ?? [],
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

  const finish = async (stopReason: 'end_turn' | 'cancelled' = 'end_turn') => {
    agent.reply(first, { stopReason })
    await waitForItem({
      kind: 'turn',
      userItemId: agentJournalSubmissionKey(send.id),
      state: stopReason === 'end_turn' ? 'completed' : 'interrupted'
    })
  }

  const notify = (update: Record<string, unknown>) =>
    agent.notify('session/update', { sessionId: SESSION, update })
  const toolCall = (
    toolCallId: string,
    name: string,
    kind: string,
    status: string,
    rawInput?: Record<string, unknown>
  ) => notify({ sessionUpdate: 'tool_call', toolCallId, name, title: name, kind, status, rawInput })
  const toolUpdate = (toolCallId: string, fields: Record<string, unknown>) =>
    notify({ sessionUpdate: 'tool_call_update', toolCallId, ...fields })
  const childStatus = (childSessionId: string, state: string) =>
    agent.notify('antigravity/session/child_update', {
      type: 'status',
      rootSessionId: SESSION,
      childSessionId,
      label: 'Monitor',
      state
    })

  return {
    agent,
    adapter,
    rig,
    first,
    request,
    finish,
    notify,
    toolCall,
    toolUpdate,
    childStatus,
    waitForIdleJournal,
    waitForItem
  }
}

describe('Antigravity ACP idle confirmation', () => {
  it.each<{
    case: string
    env: Record<string, string>
    envToDelete: string[]
    expected: number | undefined
  }>([
    { case: 'inherits the parent value', env: {}, envToDelete: [], expected: 500_000 },
    {
      case: 'prefers the launch overlay',
      env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: '600K' },
      envToDelete: [],
      expected: 600_000
    },
    {
      case: 'honors deletion even after an overlay',
      env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: '600K' },
      envToDelete: ['AGY_CLI_AUTO_COMPACT_OVERRIDE'],
      expected: undefined
    }
  ])('reports the child threshold when it $case', async ({ env, envToDelete, expected }) => {
    vi.stubEnv('AGY_CLI_AUTO_COMPACT_OVERRIDE', '500K')
    const chat = await openAntigravityChat({ env, envToDelete })
    chat.notify({ sessionUpdate: 'usage_update', used: 460_000, size: 1_048_576 })
    await chat.finish()
    await eventually(async () => {
      const options = await chat.rig.host.readOptions(HOST_TEST_SESSION)
      expect(options).toMatchObject({
        contextUsage: { current: { used: { kind: 'estimate', usage: { inputTokens: 460_000 } } } }
      })
      const used = options?.contextUsage?.current?.used
      expect(used?.kind === 'estimate' ? used.autoCompactAtTokens : undefined).toBe(expected)
    })
  })

  it('holds background commands and schedules across non-cancel turn errors and releases on completion without pinning foreground calls', async () => {
    const chat = await openAntigravityChat()
    chat.toolCall('bg-cmd', 'run_command', 'execute', 'in_progress', {
      CommandLine: 'sleep 600',
      WaitMsBeforeAsync: 500
    })
    chat.notify({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Started in background.' }
    })
    chat.toolCall('bg-sched', 'schedule', 'other', 'in_progress', {
      DurationSeconds: 600,
      Prompt: 'Check build'
    })
    chat.toolCall('sync-read', 'read_file', 'read', 'in_progress', { Path: '/tmp/README.md' })
    chat.toolCall('fg-cmd', 'run_command', 'execute', 'in_progress', { CommandLine: 'git status' })
    chat.agent.fail(chat.first, -32603, 'transient provider error')
    await chat.waitForIdleJournal()

    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('unknown')
    await chat.rig.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)

    chat.toolUpdate('bg-cmd', { status: 'completed', rawOutput: { exit_code: 0 } })
    await chat.waitForItem({
      blocks: expect.arrayContaining([
        expect.objectContaining({ type: 'background-task', taskId: 'bg-cmd', state: 'done' })
      ])
    })
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('unknown')

    chat.toolUpdate('bg-sched', { status: 'completed' })
    await vi.waitFor(() => expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined())
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)
    await chat.rig.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(false)
  })

  it('holds an in-turn background command on its own across a non-cancel turn error', async () => {
    const chat = await openAntigravityChat()
    chat.toolCall('bg-only', 'run_command', 'execute', 'in_progress', {
      CommandLine: 'sleep 600',
      WaitMsBeforeAsync: 500
    })
    chat.notify({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Started in background.' }
    })
    chat.agent.fail(chat.first, -32603, 'transient provider error')
    await chat.waitForIdleJournal()

    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('unknown')
    await chat.rig.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)

    chat.toolUpdate('bg-only', { status: 'completed', rawOutput: { exit_code: 0 } })
    await vi.waitFor(() => expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined())
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)
    await chat.rig.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(false)
  })

  it('tracks early schedules and approval-gated commands on live registered children without pinning orphans or pending calls', async () => {
    const chat = await openAntigravityChat()
    await chat.finish()

    // Unregistered prefixed child call must never pin while unregistered.
    const unknownChild = '99999999-2222-3333-4444-555555555555'
    chat.toolCall(`${unknownChild}:sched-orphan`, 'schedule', 'other', 'in_progress')
    await chat.waitForItem({ kind: 'tool-call', callId: `${unknownChild}:sched-orphan` })
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined()

    // A child schedule arriving before observer registration activates as soon as the child registers.
    const childId = '11111111-2222-3333-4444-555555555555'
    chat.toolCall(`${childId}:sched-early`, 'schedule', 'other', 'in_progress')
    await chat.waitForItem({ kind: 'tool-call', callId: `${childId}:sched-early` })
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined()

    chat.childStatus(childId, 'idle')
    await vi.waitFor(async () =>
      expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('busy')
    )
    chat.toolUpdate(`${childId}:sched-early`, { status: 'completed' })
    await vi.waitFor(() => expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined())

    // Sync read_file and status-less updates on a pending approval command must not pin the parent.
    chat.toolCall(`${childId}:read-1`, 'read_file', 'read', 'in_progress', { Path: '/tmp/a.txt' })
    await chat.waitForItem({ kind: 'tool-call', callId: `${childId}:read-1` })
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined()

    chat.toolCall(`${childId}:cmd-1`, 'run_command', 'execute', 'pending', {
      CommandLine: 'sleep 600'
    })
    await chat.waitForItem({ kind: 'tool-call', callId: `${childId}:cmd-1` })
    chat.toolUpdate(`${childId}:cmd-1`, { rawInput: { CommandLine: 'sleep 601' } })
    await chat.waitForItem({
      kind: 'tool-call',
      callId: `${childId}:cmd-1`,
      input: { command: 'sleep 601' }
    })
    expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined()

    // Once approved (in_progress without repeating kind), the child command protects the parent.
    chat.toolUpdate(`${childId}:cmd-1`, { status: 'in_progress' })
    await vi.waitFor(async () =>
      expect(await chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBe('busy')
    )

    // Heavy churn from distinct unregistered child IDs must never evict a registered child's call.
    for (let i = 0; i < 130; i += 1) {
      const orphanId = `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`
      chat.toolCall(`${orphanId}:sched`, 'schedule', 'other', 'in_progress')
    }
    await chat.waitForItem({
      kind: 'tool-call',
      callId: '00000000-0000-0000-0000-000000000129:sched'
    })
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
    chat.childStatus(childId, 'completed')
    await vi.waitFor(() => expect(chat.adapter.confirmIdle(HOST_TEST_SESSION)).toBeUndefined())
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)
    await chat.rig.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(false)
  })
})
