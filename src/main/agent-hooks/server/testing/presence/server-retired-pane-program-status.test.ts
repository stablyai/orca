import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { agentHookRuntimeDeps } from '../../../runtime/agent-hook-runtime-deps'
import { OrcaRuntimeService } from '../../../../runtime/orca-runtime'
import { partialRuntimeStore } from '../../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { registerBoundPty } from '../../../../runtime/terminal/layout/bind-first-pane.test-fixture'
import {
  buildBody,
  ingestProgramStatusOsc,
  LEAF_1,
  PANE,
  postHookEvent
} from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const probe = vi.hoisted(() =>
  vi.fn(async (): Promise<'live' | 'unverifiable' | 'exited'> => 'exited')
)
vi.mock('../../../../../shared/agent-status/process/agent-process-presence-probe', () => ({
  probeAgentProcessPresence: probe
}))

const AGENT_PROCESS = JSON.stringify({
  pid: 4001,
  platform: process.platform,
  startTime: 'birth-4001'
})

const settle = async () => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

describe('OSC 7501 recovery after pane retirement', () => {
  let server: AgentHookServer

  beforeEach(async () => {
    probe.mockResolvedValue('exited')
    server = new AgentHookServer()
    await server.start({ env: 'production' })
  })

  afterEach(() => {
    server.stop()
    probe.mockReset()
  })

  // A launched agent's command mark retires its pane and leaves a hidden ended resume row. A program
  // started there afterwards whose hooks never reach Orca has only OSC 7501 to say it runs.
  it('lists a restarted OSC 7501 program over a retired ended resume row without inheriting its session', async () => {
    const start = await postHookEvent(
      server,
      buildBody(
        { hook_event_name: 'SessionStart', session_id: 'dsh-old' },
        { agentProcess: AGENT_PROCESS }
      ),
      '/hook/dsh'
    )
    expect(start.status).toBe(204)

    server.retireProcessAuthority(PANE, { confirmedExit: true })
    await settle()
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)

    ingestProgramStatusOsc(server, '\x1b]7501;state=idle:app=dsh-tui\x1b\\')

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({
        paneKey: PANE,
        agentType: 'dsh',
        state: 'done',
        sessionBoundary: true
      })
    ])
    expect(server.getStatusSnapshot()[0]?.providerSession).toBeUndefined()
    expect(server.getStatusSnapshot()[0]?.providerSessionOnly).toBeUndefined()
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)
    expect(await server.checkAgentPresenceSince(PANE, 0)).toBeNull()
  })

  it('does not let an exited working resume row of another agent suppress a restarted OSC 7501 program', async () => {
    const res = await postHookEvent(
      server,
      buildBody(
        { hook_event_name: 'UserPromptSubmit', prompt: 'old task', session_id: 'claude-old' },
        { agentProcess: AGENT_PROCESS }
      ),
      '/hook/claude'
    )
    expect(res.status).toBe(204)

    server.retireProcessAuthority(PANE, { confirmedExit: true })
    await settle()
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)

    ingestProgramStatusOsc(server, '\x1b]7501;state=idle:app=dsh-tui\x1b\\')

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ paneKey: PANE, agentType: 'dsh', state: 'done' })
    ])
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)
  })

  it('keeps a revived OSC 7501 row when the retired process probe resolves exited afterwards', async () => {
    let finishProbe: (verdict: 'exited') => void = () => {}
    probe.mockImplementationOnce(() => new Promise((resolve) => (finishProbe = resolve)))
    const res = await postHookEvent(
      server,
      buildBody(
        { hook_event_name: 'SessionStart', session_id: 'dsh-old' },
        { agentProcess: AGENT_PROCESS }
      ),
      '/hook/dsh'
    )
    expect(res.status).toBe(204)

    server.retireProcessAuthority(PANE, { confirmedExit: true })
    ingestProgramStatusOsc(server, '\x1b]7501;state=idle:app=dsh-tui\x1b\\')
    finishProbe('exited')
    await settle()

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ paneKey: PANE, agentType: 'dsh', state: 'done' })
    ])
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)
  })

  it('ignores pre-exit OSC 7501 and shell prompt-start projections while admitting post-exit reports', async () => {
    const deps = agentHookRuntimeDeps(server, { read: () => ({ kind: 'unobserved' }) }, () => ({}))
    const runtime = new OrcaRuntimeService(partialRuntimeStore({}), undefined, deps)
    const ptyId = 'pty-osc-retire'
    // A Windows SSH worktree has no foreground probe, so OSC 133;D retires synchronously inside onPtyData.
    const worktreeId = 'repo::C:\\wt'
    try {
      registerBoundPty(runtime, ptyId, worktreeId, 'ssh-win', {
        tabId: 'tab-1',
        leafId: LEAF_1,
        terminalHandle: 'term_1',
        incarnationId: 'inc-1',
        agentLaunchAuthority: { launchToken: 'tok-1', launchAgent: 'pi' }
      })
      runtime.onPtyData(
        ptyId,
        '\x1b]7501;state=done:app=pi\x1b\\\x1b]7501;state=working:id=sub/1:app=pi-subagents\x1b\\',
        1
      )
      expect(deps.getAgentStatusSnapshot()).toEqual([
        expect.objectContaining({ paneKey: PANE, agentType: 'pi', state: 'working' })
      ])

      // Shell 133;D retires the pane, then 133;A drops the working child from the kept done root.
      runtime.onPtyData(ptyId, '\x1b]133;D;0\x07', 2)
      runtime.onPtyData(ptyId, '\x1b]133;A\x07', 3)
      expect(deps.getAgentStatusSnapshot()).toEqual([])

      // A single chunk carrying a dying program's done report before 133;D must not revive its pane.
      runtime.onPtyData(ptyId, '\x1b]7501;state=idle:app=dsh-tui\x1b\\', 4)
      expect(deps.getAgentStatusSnapshot()).toEqual([
        expect.objectContaining({ paneKey: PANE, agentType: 'dsh', state: 'done' })
      ])
      registerBoundPty(runtime, ptyId, worktreeId, 'ssh-win', {
        tabId: 'tab-1',
        leafId: LEAF_1,
        terminalHandle: 'term_1',
        incarnationId: 'inc-1',
        agentLaunchAuthority: { launchToken: 'tok-2', launchAgent: 'dsh' }
      })
      runtime.onPtyData(ptyId, '\x1b]7501;state=done:app=dsh-tui\x1b\\\x1b]133;D;0\x07', 5)
      expect(deps.getAgentStatusSnapshot()).toEqual([])

      // A single chunk where a new program reports after 133;D still revives the pane.
      runtime.onPtyData(
        ptyId,
        '\x1b]133;D;0\x07\x1b]133;A\x07\x1b]7501;state=idle:app=dsh-tui\x1b\\',
        6
      )
      expect(deps.getAgentStatusSnapshot()).toEqual([
        expect.objectContaining({ paneKey: PANE, agentType: 'dsh', state: 'done' })
      ])
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  })

  it('does not let a retired cancelled row latch suppress a restarted OSC 7501 working report', async () => {
    const start = await postHookEvent(
      server,
      buildBody(
        { hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: 'dsh-cancelled' },
        { agentProcess: AGENT_PROCESS }
      ),
      '/hook/dsh'
    )
    expect(start.status).toBe(204)
    const working = server.getStatusSnapshot()[0]
    expect(working?.state).toBe('working')
    expect(
      server.inferInterrupt({
        paneKey: PANE,
        intent: 'ctrl-c',
        baselineAgentType: 'dsh',
        baselinePrompt: working!.prompt,
        baselineUpdatedAt: working!.receivedAt,
        baselineStateStartedAt: working!.stateStartedAt
      })
    ).toBe(true)

    server.retireProcessAuthority(PANE, { confirmedExit: true })
    await settle()
    expect(server.getStatusSnapshot()[0]?.providerSessionOnly).toBe(true)
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)

    ingestProgramStatusOsc(server, '\x1b]7501;state=working:app=dsh-tui\x1b\\')

    expect(server.getStatusSnapshot()).toEqual([
      expect.objectContaining({ paneKey: PANE, agentType: 'dsh', state: 'working' })
    ])
    expect(server.getStatusSnapshot()[0]?.providerSessionOnly).toBeUndefined()
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)
  })

  it('ignores a same-chunk pre-exit OSC 7501 report when daemon transient scanning is delegated', async () => {
    const deps = agentHookRuntimeDeps(server, { read: () => ({ kind: 'unobserved' }) }, () => ({}))
    const runtime = new OrcaRuntimeService(partialRuntimeStore({}), undefined, deps)
    const ptyId = 'pty-osc-delegated'
    const worktreeId = 'repo::C:\\wt'
    try {
      registerBoundPty(runtime, ptyId, worktreeId, 'ssh-win', {
        tabId: 'tab-1',
        leafId: LEAF_1,
        terminalHandle: 'term_1',
        incarnationId: 'inc-1',
        agentLaunchAuthority: { launchToken: 'tok-1', launchAgent: 'dsh' }
      })
      runtime.setPtyTransientFactDelegation(ptyId, true)
      runtime.onPtyData(ptyId, '\x1b]7501;state=working:app=dsh-tui\x1b\\', 1)
      expect(deps.getAgentStatusSnapshot()).toEqual([
        expect.objectContaining({ paneKey: PANE, agentType: 'dsh', state: 'working' })
      ])

      // Daemon relays command-finished and retires the pane before the batched exit chunk arrives.
      runtime.emitDaemonPtyTransientFact(ptyId, { kind: 'command-finished', exitCode: 0 })
      expect(deps.getAgentStatusSnapshot()).toEqual([])

      runtime.onPtyData(ptyId, '\x1b]7501;state=done:app=dsh-tui\x1b\\\x1b]133;D;0\x07', 2)
      expect(deps.getAgentStatusSnapshot()).toEqual([])

      runtime.onPtyData(ptyId, '\x1b]133;A\x07\x1b]7501;state=idle:app=dsh-tui\x1b\\', 3)
      expect(deps.getAgentStatusSnapshot()).toEqual([
        expect.objectContaining({ paneKey: PANE, agentType: 'dsh', state: 'done' })
      ])
    } finally {
      await runtime.onPtyExit(ptyId, 0)
    }
  })
})
