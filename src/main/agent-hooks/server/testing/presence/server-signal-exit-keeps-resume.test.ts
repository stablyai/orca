import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { refusesPaneResume } from '../../pane-agent-identity'
import { OrcaRuntimeService } from '../../../../runtime/orca-runtime'
import { agentHookRuntimeDeps } from '../../../runtime/agent-hook-runtime-deps'
import type { AgentProcessPresence } from '../../../../../shared/agent-status/process/agent-process-presence'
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
vi.mock('../../../../../shared/agent-status/process/agent-process-presence-probe', () => ({
  probeAgentProcessPresence: probe
}))
vi.mock('../../../../startup/quit/host-shutdown-state', () => ({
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
  }

  protected override collectAgentStatusPaneKeysForPty(): Set<string> {
    return new Set([PANE])
  }

  protected override retirePtyAgentLaunchAuthority(_ptyId: string, confirmedExit?: boolean): void {
    this.retireAgentHookCompatibilityAuthorityFn?.(PANE, { confirmedExit })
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
    runtime.onPtyData('pty-1', `\x1b]133;D;${exitCode}\x07`, 1)
    await settle()
    runtime.onPtyData('pty-1', '\x1b]0;user@host: ~\x07user@host:~$ ', 2)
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

  it('keeps the resume when only the probe finds the agent gone', async () => {
    await agentDies(143)

    expectEnded()
    expect(retireSavedRecord).not.toHaveBeenCalled()
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(false)
  })

  it.each([137, 129])('tells orchestration of a %i death, keeping the resume', async (code) => {
    await agentDies(code)

    expectEnded()
    expect(retireSavedRecord).not.toHaveBeenCalled()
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

  it('keeps the resume when the next command at the prompt exits 0', async () => {
    await agentDies(143)
    // `ls` right after the kill: its own start (133;C) and a clean finish.
    runtime.onPtyData('pty-1', '\x1b]133;C\x07', 3)
    runtime.onPtyData('pty-1', '\x1b]133;D;0\x07', 4)
    await settle()

    expect(retireSavedRecord).not.toHaveBeenCalled()
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(false)
  })

  // A power-off can save the pane's ended row and lose its exit, which saves in a later batch.
  it('keeps the resume when only the saved row survives', async () => {
    await agentDies(143)
    server.forgetAgentExit(PANE)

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
    runtime.onPtyData('pty-1', `\x1b]133;D;${code}\x07`, 1)
    await settle()
    expectRetired()
  })

  // One mark records the exit twice: its recheck and its own probe both find the process gone.
  it('stays retired when one exit is recorded twice', () => {
    server.noteUserEndedAgent(PANE)
    // The same process the pane's hooks reported.
    const platform =
      process.platform === 'win32' || process.platform === 'linux' ? process.platform : 'darwin'
    const ended: AgentProcessPresence = {
      agent: 'claude',
      process: {
        pid: 4001,
        platform,
        startTime: 'b'
      },
      ended: true
    }
    server.reconcileEndedProcessForPaneKeys([PANE], {
      preserveResumeIdentity: true,
      endedPresence: ended
    })
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(true)

    server.reconcileEndedProcessForPaneKeys([PANE], {
      preserveResumeIdentity: true,
      endedPresence: ended
    })
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(true)
    expect(retireSavedRecord).toHaveBeenCalledTimes(1)
  })

  it('retires the resume when a probe beats the mark', async () => {
    probe.mockResolvedValue('exited')
    await server.checkAgentPresence(PANE)
    await settle()
    expect(retireSavedRecord).not.toHaveBeenCalled()

    runtime.onPtyData('pty-1', '\x1b]133;D;0\x07', 1)
    await settle()
    expectRetired()
    // Its saved row no longer keeps the resume either.
    server.forgetAgentExit(PANE)
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(true)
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
    runtime.onPtyData('pty-1', `\x1b]133;D;${code}\x07`, 1)
    await settle()
    expectKept()
  })

  it('keeps the resume when a late 0 mark arrives after a kept exit during OS shutdown', async () => {
    probe.mockResolvedValue('exited')
    await server.checkAgentPresence(PANE)
    await settle()
    expectKept()

    shutdownState.systemSessionEnding = true
    expect(server.noteUserEndedAgent(PANE)).toBe(false)
    expectKept()
  })

  it('keeps the resume when a user-end note landed just before the OS shutdown latch flipped', () => {
    server.noteUserEndedAgent(PANE)
    shutdownState.systemSessionEnding = true
    const platform =
      process.platform === 'win32' || process.platform === 'linux' ? process.platform : 'darwin'
    server.reconcileEndedProcessForPaneKeys([PANE], {
      preserveResumeIdentity: true,
      endedPresence: {
        agent: 'claude',
        process: { pid: 4001, platform, startTime: 'b' },
        ended: true
      }
    })
    expectKept()
  })

  it('keeps the resume on a 0 mark within the query-session-end window', async () => {
    server.noteSystemSessionQueryEnding()
    probe.mockResolvedValue('exited')
    runtime.onPtyData('pty-1', '\x1b]133;D;0\x07', 1)
    await settle()
    expectKept()
  })

  it('retires the resume again once a cancelled query-session-end window expires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const queryEndedAt = 1_700_000_000_000
    vi.setSystemTime(queryEndedAt)
    server.noteSystemSessionQueryEnding()
    vi.setSystemTime(queryEndedAt + 15_000)
    probe.mockResolvedValue('exited')
    runtime.onPtyData('pty-1', '\x1b]133;D;0\x07', 1)
    await settle()
    expect(retireSavedRecord).toHaveBeenCalledWith(PANE, expect.any(Number))
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(true)
  })

  it('retires the resume on an explicit quit hook even during query-session-end', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_700_000_000_000)
    server.noteSystemSessionQueryEnding()
    await post({ hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' })
    await settle()
    expect(retireSavedRecord).toHaveBeenCalledWith(PANE, expect.any(Number))
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    expect(server.paneAgentIdentity(PANE)?.resumeKept).toBeUndefined()
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(true)
  })

  it('retires the resume on a 130 mark after user terminal input cancels query-session-end', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_700_000_000_000)
    server.noteSystemSessionQueryEnding()
    server.observeClaudeTerminalEvidence(PANE, { kind: 'input', data: '\x03', fromUser: true })
    probe.mockResolvedValue('exited')
    runtime.onPtyData('pty-1', '\x1b]133;D;130\x07', 1)
    await settle()
    expect(retireSavedRecord).toHaveBeenCalledWith(PANE, expect.any(Number))
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    expect(server.paneAgentIdentity(PANE)?.resumeKept).toBeUndefined()
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(true)
  })

  it('keeps the resume on a 0 mark when only non-user terminal input arrives during query-session-end', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_700_000_000_000)
    server.noteSystemSessionQueryEnding()
    server.observeClaudeTerminalEvidence(PANE, { kind: 'input', data: 'mail\r' })
    probe.mockResolvedValue('exited')
    runtime.onPtyData('pty-1', '\x1b]133;D;0\x07', 1)
    await settle()
    expectKept()
  })

  it('stays retired when a duplicate exit arrives during shutdown for an agent the user already quit', () => {
    server.noteUserEndedAgent(PANE)
    const platform =
      process.platform === 'win32' || process.platform === 'linux' ? process.platform : 'darwin'
    const ended: AgentProcessPresence = {
      agent: 'claude',
      process: { pid: 4001, platform, startTime: 'b' },
      ended: true
    }
    server.reconcileEndedProcessForPaneKeys([PANE], {
      preserveResumeIdentity: true,
      endedPresence: ended
    })
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(true)
    expect(server.paneAgentIdentity(PANE)?.resumeKept).toBeUndefined()

    shutdownState.systemSessionEnding = true
    server.reconcileEndedProcessForPaneKeys([PANE], {
      preserveResumeIdentity: true,
      endedPresence: ended
    })
    expect(refusesPaneResume(server.paneAgentIdentity(PANE))).toBe(true)
    expect(server.paneAgentIdentity(PANE)?.resumeKept).toBeUndefined()
    expect(retireSavedRecord).toHaveBeenCalledTimes(1)
  })
})
