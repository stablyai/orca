import { TerminalRunFactsRegister } from '../../terminal/lifecycle/terminal-run-facts'
import { expect, it, vi } from 'vitest'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING
} from '../../terminal/output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { AutomaticPaneMover, UNSENT_INPUT } from './automatic-pane-move'
import { createClaudeAutomaticTerminalAdapter } from './automatic-terminal-adapters'
import { makeMockRuntime } from '../../terminal/recovery/terminal-usage-limit.test-fixture'

function makePty(ptyId: string): RuntimePtyWorktreeRecord {
  return {
    ptyId,
    incarnationId: null,
    worktreeId: 'wt-1',
    connectionId: null,
    runtimeSessionOwned: false,
    isWsl: null,
    wslDistro: null,
    launchConfig: null,
    launchToken: null,
    launchIncarnationId: null,
    launchAgent: null,
    launchCommandAgent: null,
    agentSessionOwners: [],
    foregroundAgent: null,
    connected: true,
    disconnectedAt: null,
    lastExitCode: null,
    lastExitCause: null,
    lastAgentStatus: null,
    lastAgentStatusObservedLive: false,
    lastAgentStatusStartedAtEpochMs: null,
    lastAgentStatusRichInvalidatedAtEpochMs: null,
    lastOscTitle: null,
    lastOscTitleAt: null,
    lastOscTitleEpochMs: null,
    managementTitle: null,
    managementTitleAt: null,
    controllerTitle: null,
    title: null,
    titleUpdatedAt: null,
    lastOutputAt: null,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailPreview: '',
    waitBlockedAt: null
  }
}

function makePane(
  ptyId: string,
  paneKey: string,
  sessionId: string | null,
  extra?: Partial<AutomaticSwitchTerminalPane>
): AutomaticSwitchTerminalPane {
  return {
    agent: 'claude',
    pty: makePty(ptyId),
    paneKey,
    session: sessionId ? { key: 'session_id', id: sessionId } : null,
    ...extra
  }
}

it('moves idle panes off the spent account, skips busy/unknown/shared/cannotFollow, and re-checks idle in beforeStop', async () => {
  let hostAccount: string | null = 'acct-b'
  const phases = new Map<string, AgentPhase>([
    ['t1:l1', 'rest'],
    ['t2:l2', 'done'],
    ['t3:l3', 'working'],
    ['t4:l4', 'needs-you'],
    ['t5:l5', 'rest'],
    ['t6:l6', 'rest'],
    ['t7:l7', 'rest'],
    ['t8:l8', 'rest'],
    ['t9:l9', 'rest']
  ])
  const accounts = new Map<string, string | null | undefined>([
    ['p1', 'acct-a'],
    ['p2', 'acct-a'],
    ['p3', 'acct-a'],
    ['p4', 'acct-a'],
    ['p5', undefined],
    ['p6', 'acct-a'],
    ['p7', 'acct-a'],
    ['p8', 'acct-a'],
    ['p9', 'acct-a']
  ])
  const panes = [
    makePane('p1', 't1:l1', 's1'),
    makePane('p2', 't2:l2', 's2'),
    makePane('p3', 't3:l3', 's3'),
    makePane('p4', 't4:l4', 's4'),
    makePane('p5', 't5:l5', 's5'),
    makePane('p6', 't6:l6', 'shared'),
    makePane('p7', 't7:l7', 'shared'),
    makePane('p8', 't8:l8', 's8', { cannotFollow: true }),
    makePane('p9', 't9:l9', 's9')
  ]
  const restarted: string[] = []
  const noted = new Map<string, string | null | undefined>()
  const adapter: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => hostAccount,
    panes: async () => panes,
    paneAccount: (pane) => accounts.get(pane.pty.ptyId),
    noteRestarted: (ptyId, acct) => {
      noted.set(ptyId, acct)
      accounts.set(ptyId, acct)
    }
  }
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    phaseOf: (key) => phases.get(key) ?? 'rest',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, _session, stillCurrent, beforeStop) => {
      if (ptyId === 'p9') {
        phases.set('t9:l9', 'working')
      }
      if (!(await stillCurrent()) || !beforeStop(makePty(ptyId))) {
        return { ok: false, reason: 'busy' }
      }
      restarted.push(ptyId)
      return { ok: true, ptyId: `${ptyId}-next` }
    }
  })

  await Promise.all(panes.map((pane) => mover.movePane('claude', adapter, pane)))
  expect(restarted).toEqual(['p1', 'p2'])
  expect(noted.get('p1-next')).toBe('acct-b')
  expect(noted.get('p2-next')).toBe('acct-b')

  hostAccount = 'acct-c'
  panes.splice(0, 2, makePane('p1-next', 't1:l1', 's1'), makePane('p2-next', 't2:l2', 's2'))
  const beforeSecond = restarted.length
  await Promise.all(panes.slice(0, 2).map((pane) => mover.movePane('claude', adapter, pane)))
  expect(restarted.slice(beforeSecond)).toEqual(['p1-next', 'p2-next'])
  expect(noted.get('p1-next-next')).toBe('acct-c')
  expect(noted.get('p2-next-next')).toBe('acct-c')
})

it.each([
  ['a screen still catching up', true, null],
  ['the last read before the stop', false, UNSENT_INPUT]
])('keeps a pane whose unsent text shows only on %s', async (_case, unsentRead, stopRefusal) => {
  let refusal: string | null = null
  const held: string[] = []
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => refusal,
    readUnsentText: async () => unsentRead,
    onHeldForUnsentText: (_provider, pane) => held.push(pane.paneKey),
    restartAgentPaneInPlace: async (ptyId, _session, stillCurrent, beforeStop) => {
      const current = await stillCurrent()
      refusal = stopRefusal
      return current && beforeStop(makePty(ptyId))
        ? { ok: true, ptyId: `${ptyId}-next` }
        : { ok: false, reason: 'busy' }
    }
  })
  const adapter: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => 'acct-b',
    panes: async () => [],
    paneAccount: () => 'acct-a'
  }

  expect(await mover.movePane('claude', adapter, makePane('p1', 't1:l1', 's1'))).toEqual({
    moved: false,
    reason: UNSENT_INPUT
  })
  expect(held).toEqual(['t1:l1'])
})

it.each([
  ['member exits', null, 'claude', 'moved'],
  ['member stays unreadable', null, null, 'foreground_unknown'],
  ['another program', 'vim', 'claude', 'foreground_other'],
  ['person types', null, 'claude', UNSENT_INPUT],
  ['command during first read', 'claude', null, 'busy'],
  ['command during retry', null, 'claude', 'busy'],
  ['process replaced', null, 'claude', 'busy'],
  ['launch replaced during holder check', 'claude', null, 'busy'],
  ['launch replaced', null, 'claude', 'busy']
] as const)(
  'rechecks only inconclusive foreground ownership when %s',
  async (scenario, first, next, expected) => {
    const pane = makePane('p1', 't1:l1', 's1')
    let typed = false
    const facts = new TerminalRunFactsRegister()
    let current = pane.pty
    let sampled = false
    const controller = {
      write: () => false,
      kill: () => false,
      getForegroundProcess: async () => (sampled ? 'claude' : 'unrecognized'),
      confirmForegroundProcess: async () => {
        if (scenario === (sampled ? 'command during retry' : 'command during first read')) {
          facts.recordInput('p1', 'driving', '\x1asleep 30\r')
        }
        if (sampled) {
          return next
        }
        sampled = true
        typed = scenario === 'person types'
        if (scenario === 'process replaced') {
          current = { ...pane.pty, incarnationId: 'new' }
        }
        if (scenario === 'launch replaced') {
          pane.pty.launchToken = 'replacement'
        }
        return first
      }
    }
    const runtime = makeMockRuntime(pane.pty, {
      ptyController: () => controller,
      claudePaneOf: () => pane
    })
    const adapter = createClaudeAutomaticTerminalAdapter(runtime)
    const mover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      readUnsentText: async () => typed,
      readTypedInputRevision: (id: string) => facts.readTypedInputRevision(id),
      restartAgentPaneInPlace: async (_id, _session, stillCurrent, beforeStop) =>
        (await stillCurrent()) && beforeStop(current)
          ? { ok: true, ptyId: 'replacement' }
          : { ok: false, reason: 'busy' }
    })
    vi.useFakeTimers()
    try {
      const move = mover.movePane(
        'claude',
        {
          ...adapter,
          hostAccount: () => 'b',
          paneAccount: () => 'a',
          panes: async () => [pane]
        },
        pane,
        { deadline: 5000, now: () => 0 }
      )
      if (scenario === 'launch replaced during holder check') {
        pane.pty.launchToken = 'replacement'
      }
      await vi.runAllTimersAsync()
      const result = await move
      expect(result.moved ? 'moved' : result.reason).toBe(expected)
    } finally {
      vi.useRealTimers()
    }
  }
)
