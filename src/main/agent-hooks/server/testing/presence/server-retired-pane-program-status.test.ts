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

    const heard: string[] = []
    server.subscribeEnrichedStatus((row) =>
      heard.push(`${row.payload.agentType} ${row.payload.state}`)
    )
    runtime.onPtyData(ptyId, FINISHED, 2)
    expect(shown()).toEqual([])
    // One chunk: the prompt re-projects the ended run's kept done record, then a new program
    // works and fails. Only the new program is heard, its result included.
    runtime.onPtyData(
      ptyId,
      PROMPT + report('state=working:app=dsh-tui') + report('state=error:app=dsh-tui'),
      3
    )
    expect(heard).toEqual(['dsh working', 'dsh done'])
    expect(shown()).toEqual([`${PANE} dsh done`])

    // A backgrounded pane: the daemon's finish fact runs ahead of the chunk that held the mark.
    launch('tok-2')
    runtime.setPtyTransientFactDelegation(ptyId, true)
    runtime.emitDaemonPtyTransientFact(ptyId, { kind: 'command-finished', exitCode: 0 })
    const lastWords =
      report('state=working:app=dsh-tui') + report('state=done:id=sub/1:app=dsh-tui')
    runtime.onPtyData(ptyId, lastWords + FINISHED, 4)
    expect(shown()).toEqual([])
    // The prompt projects the rest its kept child leaves; a result alone may be the ended program's.
    runtime.onPtyData(ptyId, PROMPT + report('state=done:app=dsh-tui'), 5)
    expect(shown()).toEqual([])
    runtime.onPtyData(ptyId, report('state=working:app=dsh-tui'), 6)
    expect(shown()).toEqual([`${PANE} dsh working`])
  } finally {
    await runtime.onPtyExit(ptyId, 0)
  }
})

it('gives a running program its own row where an agent ended, and keeps that agent’s leftovers out', async () => {
  const START = Date.parse('2026-01-01T00:00:00Z')
  vi.useFakeTimers({ toFake: ['Date'], now: START })
  let proveExit: (verdict: 'exited') => void = () => {}
  probe.mockImplementation(() => new Promise((resolve) => (proveExit = resolve)))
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
      resumeOnly: row.providerSessionOnly,
      since: row.stateStartedAt
    }))
  const own = { session: undefined, resumeOnly: undefined }

  // The same agent starts again mid-turn before the first one's exit is proven: the hidden row a
  // retired pane keeps for resume matches its report, and is still not its conversation.
  expect((await turn('first', 4001)).status).toBe(204)
  server.retireProcessAuthority(PANE, { confirmedExit: true })
  vi.setSystemTime(START + 60_000)
  ingestProgramStatusOsc(server, report('state=working:app=claude-code'))
  proveExit('exited')
  await postHookEvent(server, buildBody({ hook_event_name: 'Stop', session_id: 'first' }))
  expect(shown()).toEqual([{ agent: 'claude', state: 'working', since: START + 60_000, ...own }])
  expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)

  // No retirement: an agent's proven exit leaves an ended row, and a program reports in the same
  // millisecond.
  expect((await turn('second', 4002)).status).toBe(204)
  server.reconcileEndedProcessForPaneKeys([PANE], {
    preserveResumeIdentity: true,
    endedPresence: { agent: 'claude', ended: true }
  })
  expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
  ingestProgramStatusOsc(server, report('state=idle:app=dsh-tui'))
  expect(shown()).toEqual([{ agent: 'dsh', state: 'done', since: START + 60_000, ...own }])
  expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)

  // A resume Orca types into a retired pane names its conversation first: that row is the run's
  // own, even when seeded in the millisecond the last program's exit was recorded.
  server.reconcileEndedProcessForPaneKeys([PANE], { endedPresence: { agent: 'dsh', ended: true } })
  server.retireProcessAuthority(PANE, { confirmedExit: true })
  server.recordLaunchResumeIdentity({
    paneKey: PANE,
    worktreeId: 'wt-1',
    agentType: 'dsh',
    providerSession: { key: 'session_id', id: 'resumed' },
    launchedAt: START + 60_000
  })
  vi.setSystemTime(START + 60_001)
  ingestProgramStatusOsc(server, report('state=working:app=dsh-tui'))
  expect(shown()).toEqual([
    { agent: 'dsh', state: 'working', since: START + 60_001, session: 'resumed' }
  ])
})
