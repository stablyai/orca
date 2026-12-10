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
import { AutomaticPaneMover } from './automatic-pane-move'
import {
  createAntigravityAutomaticTerminalAdapter,
  createClaudeAutomaticTerminalAdapter,
  type AutomaticTerminalRuntime
} from './automatic-terminal-adapters'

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

  await mover.moveAfterSwitch('claude', adapter, 'acct-a')
  expect(restarted).toEqual(['p1', 'p2'])
  expect(noted.get('p1-next')).toBe('acct-b')
  expect(noted.get('p2-next')).toBe('acct-b')

  hostAccount = 'acct-c'
  panes.splice(0, 2, makePane('p1-next', 't1:l1', 's1'), makePane('p2-next', 't2:l2', 's2'))
  const beforeSecond = restarted.length
  await mover.moveAfterSwitch('claude', adapter, 'acct-b')
  expect(restarted.slice(beforeSecond)).toEqual(['p1-next', 'p2-next'])
  expect(noted.get('p1-next-next')).toBe('acct-c')
  expect(noted.get('p2-next-next')).toBe('acct-c')
})

it('carries spent accounts and mid-spawn replacements across overlapping A->B->C switches', async () => {
  let hostAccount: string | null = 'acct-b'
  const accounts = new Map<string, string | null | undefined>([
    ['p1', 'acct-a'],
    ['p2', 'acct-a'],
    ['p-other', 'acct-d']
  ])
  const panes = [
    makePane('p1', 't1:l1', 's1'),
    makePane('p2', 't2:l2', 's2'),
    makePane('p-other', 't3:l3', 's3')
  ]
  const adapter: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => hostAccount,
    panes: async () => panes,
    paneAccount: (pane) => accounts.get(pane.pty.ptyId),
    noteRestarted: (ptyId, acct, ctx) => {
      if (ctx?.previousPtyId) {
        accounts.delete(ctx.previousPtyId)
      }
      accounts.set(ptyId, acct)
      const idx = panes.findIndex((p) => p.pty.ptyId === ctx?.previousPtyId)
      if (idx !== -1) {
        panes[idx] = makePane(ptyId, panes[idx].paneKey, ctx?.session?.id ?? null)
      }
    }
  }
  let secondSwitch: Promise<void> | undefined
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    phaseOf: () => 'rest',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId) => {
      if (ptyId === 'p1') {
        // B -> C commits while p1 is mid-spawn during A -> B.
        hostAccount = 'acct-c'
        secondSwitch = mover.moveAfterSwitch('claude', adapter, 'acct-b')
      }
      return { ok: true, ptyId: `${ptyId}-next` }
    }
  })

  await mover.moveAfterSwitch('claude', adapter, 'acct-a')
  await secondSwitch
  expect(panes.map((p) => accounts.get(p.pty.ptyId))).toEqual(['acct-c', 'acct-c', 'acct-d'])
})

it('prunes orphaned Claude restart notes and caches account snapshots across busy panes until the host selection changes', async () => {
  const ptysById = new Map<string, RuntimePtyWorktreeRecord>()
  const restartedClaudePanes = new Map<
    string,
    { session: { key: 'session_id'; id: string }; accountId: string | null | undefined }
  >()
  for (let i = 0; i < 100; i += 1) {
    ptysById.set(`busy-${i}`, makePty(`busy-${i}`))
    restartedClaudePanes.set(`evicted-${i}`, {
      session: { key: 'session_id', id: `s-${i}` },
      accountId: 'acct-b'
    })
  }
  let host = 'acct-b'
  const getSnapshot = vi.fn(() => ({
    activeAccountId: host,
    accounts: [],
    systemDefaultId: null,
    systemDefaultConfigDir: '/tmp/sys',
    managedConfigDirById: { 'acct-a': '/tmp/a', 'acct-b': '/tmp/b' }
  }))
  const rt: AutomaticTerminalRuntime = {
    ptysById,
    ptyController: () => null,
    restartedClaudePanes,
    getClaudeSelectionEpoch: () => 1,
    agyTerminalNotes: new Map(),
    agyPanePlans: () => Promise.resolve(),
    handleByPtyId: new Map(),
    claudeAgentTeams: { holdsHandle: () => false },
    accounts: { getClaudeAccountsSnapshot: getSnapshot },
    store: () => ({
      getSettings: () => ({ activeClaudeManagedAccountIdsByRuntime: { host, wsl: {} } })
    }),
    isReattachedPty: () => false,
    paneOfPty: (pty) => ({ paneKey: pty ? `tab:${pty.ptyId}` : null }),
    listClaudePanes: () =>
      Array.from(ptysById.values()).map((pty) => ({
        pty,
        session: { key: 'session_id' as const, id: pty.ptyId }
      })),
    snapshotAgyHostPtys: () => [],
    claudePaneOf: () => null,
    getAgentStatusRowsForPane: () => [],
    agyTerminalOf: () => null,
    agyInFront: async () => false,
    forgetAgyInvocation: () => {}
  }
  const adapter = createClaudeAutomaticTerminalAdapter(rt)
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    phaseOf: () => 'working',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: vi.fn()
  })

  await mover.moveAfterSwitch('claude', adapter, 'acct-a')
  expect(restartedClaudePanes.size).toBe(0)
  expect(getSnapshot).toHaveBeenCalledTimes(1)

  // A switch that keeps running sessions changes the saved selection without bumping the epoch.
  host = 'acct-c'
  expect(adapter.hostAccount()).toBe('acct-c')
  expect(getSnapshot).toHaveBeenCalledTimes(2)
})

it('skips Antigravity foreground probes for busy panes, skips session-null panes, and releases prior note disposers', async () => {
  const ptysById = new Map<string, RuntimePtyWorktreeRecord>()
  const notes = new Map<
    string,
    { account: string; conversationId: string | null; exit: () => void }
  >()
  for (let i = 0; i < 50; i += 1) {
    const id = `agy-busy-${i}`
    ptysById.set(id, makePty(id))
    notes.set(id, { account: 'acct-a', conversationId: `c-${i}`, exit: vi.fn() })
  }
  ptysById.set('agy-nosess', makePty('agy-nosess'))
  notes.set('agy-nosess', { account: 'acct-a', conversationId: null, exit: vi.fn() })

  const agyInFront = vi.fn(async () => true)
  const forgetAgyInvocation = vi.fn((ptyId: string) => {
    const entry = notes.get(ptyId)
    if (entry) {
      notes.delete(ptyId)
      entry.exit()
    }
  })
  const rt: AutomaticTerminalRuntime = {
    ptysById,
    ptyController: () => null,
    restartedClaudePanes: new Map(),
    getClaudeSelectionEpoch: () => 0,
    agyTerminalNotes: notes,
    agyPanePlans: () => Promise.resolve(),
    handleByPtyId: new Map(),
    claudeAgentTeams: { holdsHandle: () => false },
    accounts: {
      getClaudeAccountsSnapshot: () => ({
        activeAccountId: null,
        accounts: [],
        systemDefaultId: null,
        systemDefaultConfigDir: '/tmp/sys',
        managedConfigDirById: {}
      })
    },
    store: () => ({ getSettings: () => ({}) }),
    isReattachedPty: () => false,
    paneOfPty: (pty) => ({ paneKey: pty ? `tab:${pty.ptyId}` : null }),
    listClaudePanes: () => [],
    snapshotAgyHostPtys: () => Array.from(ptysById.values()),
    claudePaneOf: () => null,
    getAgentStatusRowsForPane: () => [],
    agyTerminalOf: (pty) => ({
      pty,
      session: pty.ptyId === 'agy-nosess' ? null : { key: 'session_id', id: pty.ptyId }
    }),
    agyInFront,
    forgetAgyInvocation
  }
  const adapter = createAntigravityAutomaticTerminalAdapter(rt)
  const restart = vi.fn()
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    phaseOf: (key) => (key === 'tab:agy-nosess' ? 'rest' : 'working'),
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: restart
  })

  await mover.moveAfterSwitch('antigravity', { ...adapter, hostAccount: () => 'acct-b' }, 'acct-a')
  expect(agyInFront).not.toHaveBeenCalled()
  expect(restart).not.toHaveBeenCalled()

  // Overwriting an existing note calls forgetAgyInvocation so its exit() disposer is not leaked.
  const prevExit = vi.fn()
  notes.set('agy-new', { account: 'acct-a', conversationId: 'c1', exit: prevExit })
  adapter.noteRestarted?.('agy-new', 'acct-b', {
    previousPtyId: 'agy-busy-0',
    session: { key: 'session_id', id: 'c1' }
  })
  expect(prevExit).toHaveBeenCalledTimes(1)
})
