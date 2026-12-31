import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runPowerShellAgentCommands } from '../../../../providers/shell-launch/windows/powershell-agent-exit.test-fixture'
import { AgentHookServer } from '../../agent-hook-server'
import { refusesPaneResume } from '../../panes/pane-agent-identity'
import { OrcaRuntimeService } from '../../../../runtime/orca-runtime'
import { agentHookRuntimeDeps } from '../../../runtime/agent-hook-runtime-deps'
import { buildBody, PANE, postHookEvent } from '../server.test-fixtures'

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
    // Windows only accepts a hook process the host proved belongs to this pane.
    server.setHookRootEvidenceReader(async () => ({ verdict: 'root', binding: 'pty-1' }))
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

  it.runIf(process.platform === 'win32')(
    'keeps the resume when a wrapped PowerShell agent crashes',
    async () => {
      const output = runPowerShellAgentCommands('codex 1')
      probe.mockResolvedValue('exited')
      runtime.parts.ingestion.onPtyData('pty-1', output, 1)
      await settle()
      expectEnded()
      expect(server.paneAgentIdentity(PANE)?.resumeKept).toBe(true)
    }
  )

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

describe('an Antigravity conversation reopened by a new process', () => {
  let server: AgentHookServer
  let userDataPath: string

  beforeEach(async () => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-agy-reopen-'))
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

  it.each([
    ['a slept pane, and binds the process', true],
    ['a finished pane with no known process', false]
  ])('keeps the turn, transcript and model of %s', async (_name, slept) => {
    if (slept) {
      server.setHookRootEvidenceReader(async () => ({ verdict: 'root', binding: 'pty-1' }))
    }
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const transcriptPath = join(userDataPath, 'transcript_full.jsonl')
    writeFileSync(
      transcriptPath,
      `${JSON.stringify({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'Earlier prompt' })}\n`
    )
    const model = 'gemini-neon-xhigh'
    const providerSession = { key: 'conversation_id' as const, id, transcriptPath, model }
    const agentProcess = (pid: number) =>
      JSON.stringify({ pid, platform: process.platform, startTime: 'a' })
    const post = (payload: Record<string, unknown>, sender?: string) =>
      postHookEvent(server, buildBody(payload, { agentProcess: sender }), '/hook/antigravity')

    await post(
      {
        hook_event_name: 'Stop',
        conversationId: id,
        transcriptPath,
        model,
        fullyIdle: true,
        last_assistant_message: 'Earlier reply.'
      },
      slept ? agentProcess(4101) : undefined
    )
    if (slept) {
      expect(server.settleTerminalPaneSleep(PANE, 'pty-1', 'first')).toBe(true)
      server.retireSleepingPaneOnSpawn(PANE, { agentType: 'antigravity', providerSession })
    }
    expect(server.hasVerifiableAgentProcess(PANE)).toBe(false)

    await post(
      { hook_event_name: 'TuiConversationChanged', conversation_id: id, agent_state: 'idle' },
      agentProcess(4102)
    )

    // A record that never named a process takes one only on the host's proof.
    expect(server.paneAgentIdentity(PANE)?.sessionOwner?.pid).toBe(slept ? 4102 : undefined)
    expect(server.getStatusSnapshotForPane(PANE)[0]).toMatchObject({
      state: 'done',
      prompt: 'Earlier prompt',
      lastAssistantMessage: 'Earlier reply.',
      providerSession
    })
  })
})
