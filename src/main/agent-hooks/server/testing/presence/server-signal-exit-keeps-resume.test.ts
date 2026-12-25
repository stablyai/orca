import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { PtyLaunchFacts } from '../../../../runtime/terminal/launch/launch-evidence'
import { AgentHookServer } from '../../agent-hook-server'
import { refusesPaneResume } from '../../pane-agent-identity'
import { captureWorktreeSleepResumeRecords } from '../../../../runtime/terminal/stop/worktree-sleep-resume-records'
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

  it('leaves the saved conversation and settings alone when only the shell survived a wake', async () => {
    const saved: SleepingAgentSessionRecord = {
      paneKey: PANE,
      worktreeId: 'wt-1',
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'session-a' },
      prompt: 'task',
      state: 'done',
      capturedAt: 1,
      updatedAt: 1,
      origin: 'worktree-sleep',
      launchConfig: { agentArgs: '--model opus', agentEnv: {} }
    }
    server.setTerminalPaneLifecycle({
      ...lifecycle(),
      isReversibleStop: () => true,
      readSavedRecord: () => saved,
      confirmProcessExit: async () => true
    })
    expect(server.settleTerminalPaneSleep(PANE, 'pty-1')).toBe(true)
    server.retireSleepingPaneOnSpawn(PANE)
    await server.reconcilePaneProcessExit(PANE)
    expect(server.paneAgentIdentity(PANE)?.resumeKept).toBe(true)
    const capture = await captureWorktreeSleepResumeRecords({
      worktreeId: 'wt-1',
      paneKeysByPtyId: new Map([['pty-1', [PANE]]]),
      launchByPtyId: new Map(),
      readRowsForPane: () => server.getStatusSnapshot(),
      readIdentity: (key, saved) => server.paneAgentIdentity(key, saved),
      readSavedRecord: async () => saved,
      checkAgentPresence: (key) => server.checkAgentPresence(key),
      capturedAt: Date.now()
    })
    expect(capture.get('pty-1')).toMatchObject({ retiredPaneKeys: [], records: [] })
  })

  it('keeps the saved settings when the workspace sleeps again right after a failed wake', async () => {
    const saved: SleepingAgentSessionRecord = {
      paneKey: PANE,
      worktreeId: 'wt-1',
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'session-a' },
      prompt: 'task',
      state: 'done',
      capturedAt: 1,
      updatedAt: 1,
      origin: 'worktree-sleep',
      restoreOnTabOpenOnly: true,
      launchConfig: { agentArgs: '--model opus', agentEnv: {} }
    }
    server.setTerminalPaneLifecycle({ ...lifecycle(), isReversibleStop: () => true })
    expect(server.settleTerminalPaneSleep(PANE, 'pty-1', 'first')).toBe(true)
    server.retireSleepingPaneOnSpawn(PANE)
    server.setTerminalPaneLifecycle({ ...lifecycle(), readSavedRecord: () => saved })
    const capture = await captureWorktreeSleepResumeRecords({
      worktreeId: 'wt-1',
      paneKeysByPtyId: new Map([['pty-1', [PANE]]]),
      launchByPtyId: new Map<string, PtyLaunchFacts>([
        ['pty-1', { incarnationId: 'i2', launchEvidence: { kind: 'gone', incarnationId: 'i2' } }]
      ]),
      readRowsForPane: () => server.getStatusSnapshot(),
      readIdentity: (key, record) => server.paneAgentIdentity(key, record),
      readSavedRecord: async () => saved,
      checkAgentPresence: (key, since) => server.checkAgentPresenceSince(key, since ?? 0),
      capturedAt: Date.now()
    })
    expect(capture.get('pty-1')).toMatchObject({ retiredPaneKeys: [], records: [] })
  })

  it('still drops a killed agent’s saved session at the next sleep', async () => {
    const saved: SleepingAgentSessionRecord = {
      paneKey: PANE,
      worktreeId: 'wt-1',
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'session-a' },
      prompt: 'task',
      state: 'done',
      capturedAt: 1,
      updatedAt: 1,
      origin: 'live',
      launchConfig: { agentArgs: '--model opus', agentEnv: {} }
    }
    await agentDies(143)
    await server.checkAgentPresence(PANE)
    await settle()
    const capture = await captureWorktreeSleepResumeRecords({
      worktreeId: 'wt-1',
      paneKeysByPtyId: new Map([['pty-1', [PANE]]]),
      launchByPtyId: new Map(),
      readRowsForPane: () => server.getStatusSnapshot(),
      readIdentity: (key, record) => server.paneAgentIdentity(key, record),
      readSavedRecord: async () => saved,
      checkAgentPresence: (key, since) => server.checkAgentPresenceSince(key, since ?? 0),
      capturedAt: Date.now()
    })
    expect(capture.get('pty-1')).toMatchObject({ retiredPaneKeys: [PANE], records: [] })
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
    runtime.onPtyData('pty-1', `\x1b]133;D;${code}\x07`, 1)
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
    runtime.onPtyData('pty-1', `\x1b]133;D;${code}\x07`, 1)
    await settle()
    expectKept()
  })

  it('keeps the resume on a 0 mark within the query-session-end window', async () => {
    server.noteSystemSessionQueryEnding()
    probe.mockResolvedValue('exited')
    runtime.onPtyData('pty-1', '\x1b]133;D;0\x07', 1)
    await settle()
    expectKept()
  })
})
