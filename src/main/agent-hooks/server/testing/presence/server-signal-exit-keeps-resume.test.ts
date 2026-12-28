import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { refusesPaneResume } from '../../panes/pane-agent-identity'
import { OrcaRuntimeService } from '../../../../runtime/orca-runtime'
import { agentHookRuntimeDeps } from '../../../runtime/agent-hook-runtime-deps'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const probe = vi.hoisted(() =>
  vi.fn(async (): Promise<'live' | 'unverifiable' | 'exited'> => 'live')
)
const shutdownState = vi.hoisted(() => ({
  hostShuttingDown: false,
  systemSessionEnding: false
}))
vi.mock('#shared/agent-status/process/agent-process-presence-probe', () => ({
  probeAgentProcessPresence: probe
}))
vi.mock('../../../../host/host-shutdown-state', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isHostShuttingDown: () => shutdownState.hostShuttingDown
}))
vi.mock('../../../../crash-reporting/process-exits/expected-teardown-state', () => ({
  isSystemSessionEnding: () => shutdownState.systemSessionEnding
}))

/** The pane's PTY, bound to the hook server as the host binds it; its shell's command mark
 *  retires the agent's launch, as a launched agent's does. */
class PaneRuntime extends OrcaRuntimeService {
  constructor(server: AgentHookServer) {
    const deps = agentHookRuntimeDeps(server, { read: () => ({ kind: 'unobserved' }) }, () => ({}))
    super(null, undefined, {
      checkHookAgentPresence: deps.checkHookAgentPresence,
      retireAgentHookCompatibilityAuthority: deps.retireAgentHookCompatibilityAuthority
    })
    Object.assign(this.parts.records, { collectAgentStatusPaneKeysForPty: () => new Set([PANE]) })
    this.parts.orchestration.retirePtyAgentLaunchAuthority = (_ptyId, confirmedExit) => {
      deps.retireAgentHookCompatibilityAuthority(PANE, { confirmedExit })
    }
  }
}

// A host power-off SIGTERMs every agent seconds before the host goes (#9827). Its shell then
// marks 143 and prints a prompt whose title (Ubuntu's default PS1) asks the probe again, which
// finds the agent gone. The agent ended, but no user ended its conversation.
describe('an agent a signal ends', () => {
  let server: AgentHookServer
  let runtime: PaneRuntime
  let userDataPath: string
  let exits: string[]
  const retireSavedRecord = vi.fn(() => undefined)

  const lifecycle = () => ({
    retireSavedRecord,
    ownsProcess: () => true,
    isStopping: () => false,
    isReversibleStop: () => false,
    isPlaced: () => true,
    agentExited: (paneKey: string) => exits.push(paneKey)
  })

  beforeEach(async () => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-signal-exit-'))
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    exits = []
    retireSavedRecord.mockClear()
    probe.mockResolvedValue('live')
    server.setTerminalPaneLifecycle(lifecycle())
    runtime = new PaneRuntime(server)
    for (const event of ['SessionStart', 'UserPromptSubmit']) {
      await post({ hook_event_name: event, source: 'startup', prompt: 'task' })
    }
    expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)
  })

  afterEach(() => {
    server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
    probe.mockReset()
  })

  const agentProcess = JSON.stringify({ pid: 4001, platform: process.platform, startTime: 'b' })
  const post = async (payload: Record<string, unknown>) => {
    const response = await postHookEvent(
      server,
      buildBody({ session_id: 'session-a', ...payload }, { agentProcess })
    )
    expect(response.status).toBe(204)
  }
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  /** The agent is gone; its shell marks the command's status, then its prompt sets a title. */
  const agentDies = async (exitCode: number) => {
    probe.mockResolvedValue('exited')
    runtime.parts.ingestion.onPtyData('pty-1', `\x1b]133;D;${exitCode}\x07`, 1)
    await settle()
    runtime.parts.ingestion.onPtyData('pty-1', '\x1b]0;user@host: ~\x07user@host:~$ ', 2)
    await settle()
  }
  const expectEnded = () => {
    expect(server.hasVerifiableAgentProcess(PANE)).toBe(false)
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    expect(exits).toContain(PANE)
  }

  it('ends its presence and keeps the pane’s resume (SIGTERM, 143, a title, the probe)', async () => {
    await post({ hook_event_name: 'SessionEnd', reason: 'other' })
    await agentDies(143)
    await server.checkAgentPresence(PANE)
    await settle()

    expectEnded()
    expect(retireSavedRecord).not.toHaveBeenCalled()
    expect(server.paneAgentIdentity(PANE)?.resumeKept).toBe(true)
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(false)
  })

  it('hides a dismissed sleeping row without turning sleep into a quit, even after restart', async () => {
    server.setTerminalPaneLifecycle({ ...lifecycle(), isReversibleStop: () => true })
    expect(server.settleTerminalPaneSleep(PANE, 'pty-1', 'first')).toBe(true)
    server.dropStatusEntry(PANE)
    const expectSleeping = () => {
      expect(server.getPublicStatusSnapshotForPane(PANE)).toEqual([])
      expect(server.paneAgentIdentity(PANE)).toMatchObject({
        ended: false,
        status: {
          paneSleep: { ptyId: 'pty-1', incarnationId: 'first' },
          providerSession: { id: 'session-a' }
        }
      })
    }
    expectSleeping()
    server.stop()
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    server.setTerminalPaneLifecycle(lifecycle())
    expectSleeping()
  })

  it('keeps the resume across a restart of the host', async () => {
    await agentDies(143)
    server.stop()
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    server.setTerminalPaneLifecycle(lifecycle())

    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(false)
  })
})

describe('an agent its user quits', () => {
  let server: AgentHookServer
  let runtime: PaneRuntime
  let userDataPath: string
  const retireSavedRecord = vi.fn(() => undefined)

  beforeEach(async () => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-user-exit-'))
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    retireSavedRecord.mockClear()
    probe.mockResolvedValue('live')
    server.setTerminalPaneLifecycle({
      retireSavedRecord,
      ownsProcess: () => true,
      isStopping: () => false,
      isReversibleStop: () => false,
      isPlaced: () => true
    })
    runtime = new PaneRuntime(server)
    for (const event of ['SessionStart', 'UserPromptSubmit']) {
      await post({ hook_event_name: event, source: 'startup', prompt: 'task' })
    }
  })

  afterEach(() => {
    server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
    probe.mockReset()
  })

  const agentProcess = JSON.stringify({ pid: 4001, platform: process.platform, startTime: 'b' })
  const post = async (payload: Record<string, unknown>) => {
    await postHookEvent(
      server,
      buildBody({ session_id: 'session-a', ...payload }, { agentProcess })
    )
  }
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  const expectRetired = () => {
    expect(retireSavedRecord).toHaveBeenCalledWith(PANE, expect.any(Number))
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(true)
  }

  it('retires the resume on its quit hook', async () => {
    await post({ hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' })
    await settle()
    expectRetired()
  })

  it.each([0, 130])('retires the resume on its shell’s %i mark', async (code) => {
    probe.mockResolvedValue('exited')
    runtime.parts.ingestion.onPtyData('pty-1', `\x1b]133;D;${code}\x07`, 1)
    await settle()
    expectRetired()
  })
})

describe('an agent ending during host or OS shutdown', () => {
  let server: AgentHookServer
  let runtime: PaneRuntime
  let userDataPath: string
  const retireSavedRecord = vi.fn(() => undefined)

  beforeEach(async () => {
    shutdownState.hostShuttingDown = false
    shutdownState.systemSessionEnding = false
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-shutdown-exit-'))
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    retireSavedRecord.mockClear()
    probe.mockResolvedValue('live')
    server.setTerminalPaneLifecycle({
      retireSavedRecord,
      ownsProcess: () => true,
      isStopping: () => false,
      isReversibleStop: () => false,
      isPlaced: () => true
    })
    runtime = new PaneRuntime(server)
    for (const event of ['SessionStart', 'UserPromptSubmit']) {
      await post({ hook_event_name: event, source: 'startup', prompt: 'task' })
    }
  })

  afterEach(() => {
    vi.useRealTimers()
    shutdownState.hostShuttingDown = false
    shutdownState.systemSessionEnding = false
    server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
    probe.mockReset()
  })

  const agentProcess = JSON.stringify({ pid: 4001, platform: process.platform, startTime: 'b' })
  const post = async (payload: Record<string, unknown>) => {
    await postHookEvent(
      server,
      buildBody({ session_id: 'session-a', ...payload }, { agentProcess })
    )
  }
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
  const expectKept = () => {
    expect(retireSavedRecord).not.toHaveBeenCalled()
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    expect(server.paneAgentIdentity(PANE)?.resumeKept).toBe(true)
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(false)
  }

  it.each([
    { latch: 'systemSessionEnding' as const, code: 0 },
    { latch: 'systemSessionEnding' as const, code: 130 },
    { latch: 'hostShuttingDown' as const, code: 0 }
  ])('keeps the resume on a $code mark while $latch is set', async ({ latch, code }) => {
    shutdownState[latch] = true
    probe.mockResolvedValue('exited')
    runtime.parts.ingestion.onPtyData('pty-1', `\x1b]133;D;${code}\x07`, 1)
    await settle()
    expectKept()
  })

  it('keeps the resume on a 0 mark within the query-session-end window', async () => {
    server.noteSystemSessionQueryEnding()
    probe.mockResolvedValue('exited')
    runtime.parts.ingestion.onPtyData('pty-1', '\x1b]133;D;0\x07', 1)
    await settle()
    expectKept()
  })
})

describe('a sleeping Antigravity pane waking up', () => {
  let server: AgentHookServer
  let userDataPath: string

  beforeEach(async () => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-agy-sleep-wake-'))
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    probe.mockResolvedValue('live')
    server.setTerminalPaneLifecycle({
      ownsProcess: () => true,
      isStopping: () => false,
      isReversibleStop: () => true,
      isPlaced: () => true
    })
  })

  afterEach(() => {
    server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
    probe.mockReset()
  })

  it('rebinds live ownership locally and preserves transcriptPath and model across local, hook, and SSH wakes', async () => {
    const convId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const transcriptPath = join(
      userDataPath,
      'brain',
      convId,
      '.system_generated',
      'logs',
      'transcript_full.jsonl'
    )
    mkdirSync(dirname(transcriptPath), { recursive: true })
    writeFileSync(
      transcriptPath,
      `${JSON.stringify({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Earlier prompt' })}\n`
    )
    const platform =
      process.platform === 'win32' || process.platform === 'linux' ? process.platform : 'darwin'
    const oldProc = JSON.stringify({ pid: 4101, platform, startTime: 'a' })
    const newProc = { pid: 4102, platform, startTime: 'b' }
    const session = {
      key: 'conversation_id' as const,
      id: convId,
      transcriptPath,
      model: 'gemini-neon-xhigh'
    }
    const postAgy = (
      payload: Record<string, unknown>,
      overrides: { paneKey?: string; tabId?: string; agentProcess?: string } = {}
    ) => postHookEvent(server, buildBody(payload, overrides), '/hook/antigravity')

    // 1. Local sleep -> wake -> OSC 7501 + TuiConversationChanged(newProc) rebinds ownership & keeps metadata.
    await postAgy(
      {
        hook_event_name: 'PreInvocation',
        conversationId: convId,
        transcriptPath,
        model: session.model,
        lastUserInput: 'Earlier prompt'
      },
      { agentProcess: oldProc }
    )
    await postAgy(
      {
        hook_event_name: 'Stop',
        conversationId: convId,
        transcriptPath,
        model: session.model,
        fullyIdle: true,
        last_assistant_message: 'Earlier reply.'
      },
      { agentProcess: oldProc }
    )
    expect(server.settleTerminalPaneSleep(PANE, 'pty-1', 'first')).toBe(true)
    server.retireSleepingPaneOnSpawn(PANE, { agentType: 'antigravity', providerSession: session })

    ingestProgramStatusOsc(server, '\x1b]7501;state=idle:app=antigravity\x1b\\')
    await postAgy(
      { hook_event_name: 'TuiConversationChanged', conversation_id: convId, agent_state: 'idle' },
      { agentProcess: JSON.stringify(newProc) }
    )
    ingestProgramStatusOsc(server, '\x1b]7501;state=idle:app=antigravity\x1b\\')

    expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)
    expect(server.paneAgentIdentity(PANE)?.sessionOwner).toEqual(newProc)
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'done',
      prompt: 'Earlier prompt',
      lastAssistantMessage: 'Earlier reply.',
      providerSession: session
    })
    expect(server.getStatusSnapshotForPane(PANE)[0]?.sessionBoundary).not.toBe(true)

    // 2. Non-launch process-less done row keeps its accepted turn and metadata on TuiConversationChanged.
    const hookPane = 'tab-hook:22222222-2222-4222-8222-222222222222'
    await postAgy(
      {
        hook_event_name: 'Stop',
        conversationId: convId,
        transcriptPath,
        model: session.model,
        fullyIdle: true,
        last_assistant_message: 'Hook reply.'
      },
      { paneKey: hookPane, tabId: 'tab-hook' }
    )
    await postAgy(
      { hook_event_name: 'TuiConversationChanged', conversation_id: convId, agent_state: 'idle' },
      { paneKey: hookPane, tabId: 'tab-hook', agentProcess: JSON.stringify(newProc) }
    )
    expect(server.getStatusSnapshotForPane(hookPane)[0]).toMatchObject({
      state: 'done',
      prompt: 'Earlier prompt',
      lastAssistantMessage: 'Hook reply.',
      providerSession: session
    })
    expect(server.getStatusSnapshotForPane(hookPane)[0]?.sessionBoundary).not.toBe(true)

    // 3. SSH/WSL sleep wake: remote TuiConversationChanged omits transcriptPath and model; keep both.
    const sshPane = 'tab-ssh:33333333-3333-4333-8333-333333333333'
    const remoteSession = {
      key: 'conversation_id' as const,
      id: convId,
      transcriptPath: '/remote/brain/a/transcript_full.jsonl',
      model: 'gemini-neon-xhigh'
    }
    server.ingestRemote(
      {
        paneKey: sshPane,
        tabId: 'tab-ssh',
        worktreeId: 'wt-1',
        source: 'antigravity',
        providerSession: remoteSession,
        payload: {
          agentType: 'antigravity',
          state: 'done',
          prompt: 'Remote prompt',
          lastAssistantMessage: 'Remote reply.'
        }
      },
      'ssh-1'
    )
    expect(server.settleTerminalPaneSleep(sshPane, 'pty-ssh', 'first')).toBe(true)
    server.retireSleepingPaneOnSpawn(sshPane, {
      agentType: 'antigravity',
      providerSession: remoteSession
    })
    server.ingestRemote(
      {
        paneKey: sshPane,
        tabId: 'tab-ssh',
        worktreeId: 'wt-1',
        source: 'antigravity',
        hookEventName: 'TuiConversationChanged',
        providerSession: { key: 'conversation_id', id: convId },
        payload: { agentType: 'antigravity', state: 'done', prompt: '', sessionBoundary: true }
      },
      'ssh-1'
    )
    expect(server.getStatusSnapshotForPane(sshPane)[0]).toMatchObject({
      state: 'done',
      prompt: 'Remote prompt',
      lastAssistantMessage: 'Remote reply.',
      providerSession: remoteSession
    })
  })
})
