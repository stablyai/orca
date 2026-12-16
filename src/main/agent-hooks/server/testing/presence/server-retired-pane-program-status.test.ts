import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

const probe = vi.hoisted(() => vi.fn<() => Promise<'exited'>>())
vi.mock('../../../../../shared/agent-status/process/agent-process-presence-probe', () => ({
  probeAgentProcessPresence: probe
}))

const report = (body: string) => `\x1b]7501;${body}\x1b\\`
const FINISHED = '\x1b]133;D;0\x07'
const PROMPT = '\x1b]133;A\x07'
let server: AgentHookServer

beforeEach(async () => {
  server = new AgentHookServer()
  await server.start({ env: 'production' })
})

afterEach(() => {
  server.stop()
  probe.mockReset()
  vi.useRealTimers()
})

// A launched agent's finish mark retires its pane. An agent started there afterwards whose hooks
// never reach Orca has only OSC 7501 to say it runs; the ended run's own reports must stay out.
it('revives a retired pane only on a running program report written after the finish mark', async () => {
  const deps = agentHookRuntimeDeps(server, { read: () => ({ kind: 'unobserved' }) }, () => ({}))
  const runtime = new OrcaRuntimeService(partialRuntimeStore({}), undefined, deps)
  const ptyId = 'pty-osc-retire'
  // A Windows SSH worktree has no foreground probe, so the finish mark retires inside onPtyData.
  const launch = (launchToken: string) =>
    registerBoundPty(runtime, ptyId, 'repo::C:\\wt', 'ssh-win', {
      tabId: 'tab-1',
      leafId: LEAF_1,
      terminalHandle: 'term_1',
      incarnationId: 'inc-1',
      agentLaunchAuthority: { launchToken, launchAgent: 'pi' }
    })
  const shown = () =>
    deps.getAgentStatusSnapshot().map((row) => `${row.paneKey} ${row.agentType} ${row.state}`)
  try {
    launch('tok-1')
    runtime.onPtyData(
      ptyId,
      report('state=done:app=pi') + report('state=working:id=sub/1:app=pi-subagents'),
      1
    )
    expect(shown()).toEqual([`${PANE} pi working`])

    runtime.onPtyData(ptyId, FINISHED, 2)
    // The prompt drops the working child and re-projects the kept done record.
    runtime.onPtyData(ptyId, PROMPT, 3)
    expect(shown()).toEqual([])

    runtime.onPtyData(ptyId, report('state=working:app=dsh-tui'), 4)
    expect(shown()).toEqual([`${PANE} dsh working`])
    // Once it has a row, the program's results are heard as well.
    runtime.onPtyData(ptyId, report('state=error:app=dsh-tui'), 5)
    expect(shown()).toEqual([`${PANE} dsh done`])

    // A backgrounded pane: the daemon's finish fact runs ahead of the chunk that held the mark.
    launch('tok-2')
    runtime.setPtyTransientFactDelegation(ptyId, true)
    runtime.emitDaemonPtyTransientFact(ptyId, { kind: 'command-finished', exitCode: 0 })
    runtime.onPtyData(ptyId, report('state=working:app=dsh-tui') + FINISHED, 6)
    expect(shown()).toEqual([])

    runtime.onPtyData(ptyId, PROMPT + report('state=idle:app=dsh-tui'), 7)
    expect(shown()).toEqual([`${PANE} dsh done`])
  } finally {
    await runtime.onPtyExit(ptyId, 0)
  }
})

it('replaces only an ended agent’s row, and keeps that agent’s late exit proof and hooks out', async () => {
  const turn = (session: string, pid: number) =>
    postHookEvent(
      server,
      buildBody(
        { hook_event_name: 'UserPromptSubmit', prompt: 'task', session_id: session },
        { agentProcess: JSON.stringify({ pid, platform: process.platform, startTime: 'b' }) }
      )
    )
  const shown = () =>
    server.getStatusSnapshot().map((row) => ({
      agent: row.agentType,
      state: row.state,
      session: row.providerSession?.id,
      resumeOnly: row.providerSessionOnly
    }))
  const own = { session: undefined, resumeOnly: undefined }

  // The same agent restarts once its exit is proven; the retired row matches its report.
  const START = Date.parse('2026-01-01T00:00:00Z')
  vi.useFakeTimers({ toFake: ['Date'], now: START })
  probe.mockResolvedValueOnce('exited')
  expect((await turn('first', 4001)).status).toBe(204)
  server.retireProcessAuthority(PANE, { confirmedExit: true })
  await new Promise((resolve) => setImmediate(resolve))
  vi.setSystemTime(START + 60_000)
  ingestProgramStatusOsc(server, report('state=working:app=claude-code'))
  expect(server.getStatusSnapshot()[0]?.stateStartedAt).toBe(START + 60_000)
  // The ended agent's exit no longer answers for the pane.
  expect(await server.checkAgentPresenceSince(PANE, 0)).toBeNull()
  await postHookEvent(server, buildBody({ hook_event_name: 'Stop', session_id: 'first' }))
  expect(shown()).toEqual([{ agent: 'claude', state: 'working', ...own }])
  expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)

  // Another agent starts where a hooked one ended mid-turn, before that one's exit proof lands.
  let proveExit: (verdict: 'exited') => void = () => {}
  probe.mockImplementationOnce(() => new Promise((resolve) => (proveExit = resolve)))
  expect((await turn('second', 4002)).status).toBe(204)
  expect(shown()).toEqual([{ agent: 'claude', state: 'working', session: 'second' }])
  server.retireProcessAuthority(PANE, { confirmedExit: true })
  ingestProgramStatusOsc(server, report('state=idle:app=dsh-tui'))
  proveExit('exited')
  await new Promise((resolve) => setImmediate(resolve))
  expect(shown()).toEqual([{ agent: 'dsh', state: 'done', ...own }])

  // A resume Orca types into the retired pane names its conversation first: that row is the run's own.
  server.recordLaunchResumeIdentity({
    paneKey: PANE,
    worktreeId: 'wt-1',
    agentType: 'dsh',
    providerSession: { key: 'session_id', id: 'resumed' },
    launchedAt: Date.parse('2100-01-01T00:00:00Z')
  })
  ingestProgramStatusOsc(server, report('state=working:app=dsh-tui'))
  expect(shown()).toEqual([{ agent: 'dsh', state: 'working', session: 'resumed' }])
})
