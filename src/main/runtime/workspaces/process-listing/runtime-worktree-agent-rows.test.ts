import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentListVerdict } from '../../../../shared/agent-status/presentation/agent-list-status'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import { AgentListVerdictMirror } from '../../client/agent-list-verdict-mirror'
import { attachRuntimeWorktreeAgentRows, withFallbackActivity } from './runtime-worktree-agent-rows'
import type { RuntimeWorktreeAgentSource } from './runtime-worktree-agent-source'
import { collectRuntimeWorktreePtyAgentSources } from './runtime-worktree-pty-agent-sources'

const PANE = 'tab-1:1'
const listed = (overrides: Partial<Extract<AgentListVerdict, { listed: true }>> = {}) => ({
  listed: true as const,
  status: 'done' as const,
  unread: true,
  clearable: true,
  sortAt: 1_000,
  title: 'Fix the build',
  ...overrides
})
const settled = { state: 'done' as const, stateStartedAt: 900 }

describe('withFallbackActivity', () => {
  it('reads a row once the fallback read covers its newest event, and only then', () => {
    expect(withFallbackActivity(listed(), settled, { read: 1_000 })).toEqual(
      listed({ unread: false })
    )
    const newer = listed({ sortAt: 1_001 })
    expect(withFallbackActivity(newer, settled, { read: 1_000 })).toBe(newer)
  })

  it('hides a clearable row once the fallback clear covers it, never a live one', () => {
    expect(withFallbackActivity(listed(), settled, { cleared: 2_000 })).toEqual({ listed: false })
    const live = listed({ clearable: false, status: 'working', unread: false })
    expect(withFallbackActivity(live, settled, { cleared: 2_000 })).toBe(live)
    // The silent window's verdict is still clearable, but the agent started working again since.
    const working = { state: 'working' as const, stateStartedAt: 1_100 }
    expect(withFallbackActivity(listed(), working, { cleared: 1_200 })).toEqual(listed())
  })

  it('keeps a turn the window has not published yet', () => {
    // Read and cleared at 2,000; the agent started a new turn at 3,000 that the silent window never published.
    const next = { state: 'done' as const, stateStartedAt: 3_000 }
    expect(withFallbackActivity(listed(), next, { read: 2_000, cleared: 2_000 })).toEqual(listed())
  })

  it('leaves every verdict alone without a fallback', () => {
    const verdict = listed()
    expect(withFallbackActivity(verdict, settled, undefined)).toBe(verdict)
    const closedChat: AgentListVerdict = { listed: false, unread: true }
    expect(withFallbackActivity(closedChat, settled, { read: 5_000 })).toBe(closedChat)
  })

  it('flips a read verdict back to unread on fallback unread for its turn, unless cleared or covered by a newer read', () => {
    const read = listed({ unread: false })
    const unread = listed({ unread: true })
    expect(withFallbackActivity(read, settled, { unread: 900 })).toEqual(unread)
    expect(
      withFallbackActivity(read, { state: 'working', stateStartedAt: 900 }, { unread: 900 })
    ).toEqual(unread)
    expect(
      withFallbackActivity(read, { state: 'working', stateStartedAt: 2_000 }, { unread: 900 })
    ).toBe(read)
    expect(withFallbackActivity(read, settled, { unread: 900, read: 500 })).toEqual(unread)
    expect(withFallbackActivity(read, settled, { unread: 900, cleared: 1_000 })).toEqual({
      listed: false
    })
  })
})

describe('worktree.ps rows after a fallback read or clear', () => {
  function rowActivity(mirror: AgentListVerdictMirror): AgentListVerdict | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields row attachment reads.
    const summary = { worktreeId: 'repo::/w', agents: [] } as unknown as RuntimeWorktreePsSummary
    const source: RuntimeWorktreeAgentSource = {
      paneKey: PANE,
      connectionId: null,
      worktreeId: 'repo::/w',
      state: 'done',
      agentType: 'codex',
      prompt: 'Fix the build',
      lastAssistantMessage: null,
      toolName: null,
      toolInput: null,
      interrupted: false,
      stateStartedAt: 900,
      updatedAt: 1_000
    }
    attachRuntimeWorktreeAgentRows({
      summaries: new Map([['repo::/w', summary]]),
      rowSources: new Map([[PANE, source]]),
      terminalTitleEvidenceByRow: new Map(),
      orchestrationByPaneKey: null,
      getSummary: () => summary,
      agentList: mirror.read(),
      agentListFallbacks: mirror.readFallbacks()
    })
    return summary.agents?.[0]?.activity
  }

  function published(): AgentListVerdictMirror {
    const mirror = new AgentListVerdictMirror(() => {})
    mirror.set({ publishedAt: 1_500, verdicts: { [PANE]: listed() } })
    return mirror
  }

  it('shows what the host took without the window as read or gone', () => {
    const read = published()
    read.noteFallback({ acknowledgedAgentsByPaneKey: { [PANE]: 1_200 } })
    expect(rowActivity(read)).toEqual(listed({ unread: false }))
    const cleared = published()
    cleared.noteFallback({ activityClearedAtByPaneKey: { [PANE]: 1_200 } })
    expect(rowActivity(cleared)).toEqual({ listed: false })
  })

  it('tells listed clients once per fallback that moves a mark', () => {
    const mirror = published()
    const heard: (ReadonlySet<string> | null)[] = []
    mirror.subscribe((paneKeys) => heard.push(paneKeys))
    mirror.noteFallback({ acknowledgedAgentsByPaneKey: { [PANE]: 1_200 } })
    mirror.noteFallback({ acknowledgedAgentsByPaneKey: { [PANE]: 1_200 } })
    expect(heard).toEqual([new Set([PANE])])
    // The window's same list again drops the fallback, so the row is unread again: clients hear of it.
    mirror.set({ publishedAt: 1_600, verdicts: { [PANE]: listed() } })
    expect(heard).toEqual([new Set([PANE]), new Set([PANE])])
    mirror.set({ publishedAt: 1_700, verdicts: { [PANE]: listed() } })
    expect(heard).toHaveLength(2)
  })

  it('keeps nothing for a pane the window never listed, or with no window at all', () => {
    const mirror = published()
    mirror.noteFallback({ acknowledgedAgentsByPaneKey: { 'tab-9:1': 1_200 } })
    const headless = new AgentListVerdictMirror(() => {})
    headless.noteFallback({ activityClearedAtByPaneKey: { [PANE]: 1_200 } })
    expect([mirror.readFallbacks().size, headless.readFallbacks().size]).toEqual([0, 0])
  })

  it("goes back to the window's own verdict once it publishes the pane", () => {
    const mirror = published()
    mirror.noteFallback({ acknowledgedAgentsByPaneKey: { [PANE]: 1_200 } })
    // A later mark-unread from the window: its verdict wins over the older fallback read.
    mirror.apply({
      kind: 'changes',
      publishedAt: 1_600,
      changed: { [PANE]: listed() },
      removed: []
    })
    expect(rowActivity(mirror)).toEqual(listed())
  })

  it('keeps fallback unread across cancelled reloads, ignores stale reads and boundary nulls, and notifies on withheld close', () => {
    const heard: (ReadonlySet<string> | null)[] = []
    const mirror = new AgentListVerdictMirror(() => {})
    mirror.subscribe((paneKeys) => heard.push(paneKeys))
    mirror.set({ publishedAt: 1_500, verdicts: { [PANE]: listed({ unread: false }) } })
    mirror.withhold()
    mirror.noteFallback({ acknowledgedAgentsByPaneKey: { [PANE]: null } })
    mirror.restore()
    expect(rowActivity(mirror)).toEqual(listed({ unread: false }))
    mirror.withhold()
    mirror.noteFallback({
      acknowledgedAgentsByPaneKey: { [PANE]: null },
      manuallyUnreadTurnsByPaneKey: { [PANE]: 900 }
    })
    mirror.noteFallback({ acknowledgedAgentsByPaneKey: { [PANE]: 500 } })
    mirror.restore()
    expect(rowActivity(mirror)).toEqual(listed({ unread: true }))
    mirror.noteFallback({
      acknowledgedAgentsByPaneKey: { [PANE]: 1_200 },
      manuallyUnreadTurnsByPaneKey: { [PANE]: null }
    })
    expect(rowActivity(mirror)).toEqual(listed({ unread: false }))
    mirror.withhold()
    heard.length = 0
    mirror.set(null)
    expect(heard).toEqual([null])
  })
})

describe('worktree.ps rows with no desktop window', () => {
  afterEach(() => vi.useRealTimers())

  function windowlessActivity(
    state: RuntimeWorktreeAgentSource['state'],
    marks: { read?: number; cleared?: number; manual?: number; parentCleared?: number } | null,
    opts: {
      attentionTurnAt?: number
      restoredUnconfirmed?: true
      parentInSources?: boolean
      orchestration?: Record<string, { parentPaneKey?: string | null }>
      agentList?: Parameters<typeof attachRuntimeWorktreeAgentRows>[0]['agentList']
    } = {}
  ): AgentListVerdict | undefined {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields row attachment reads.
    const summary = { worktreeId: 'repo::/w', agents: [] } as unknown as RuntimeWorktreePsSummary
    const row = (paneKey: string, s: RuntimeWorktreeAgentSource['state'], stateStartedAt: number) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields row attachment reads.
      ({
        paneKey,
        connectionId: null,
        worktreeId: 'repo::/w',
        state: s,
        agentType: 'codex',
        prompt: 'Fix',
        stateStartedAt,
        updatedAt: 1_000
      }) as RuntimeWorktreeAgentSource
    const rowSources = new Map<string, RuntimeWorktreeAgentSource>([
      [PANE, { ...row(PANE, state, 900), ...opts }],
      ...(opts.parentInSources ? ([['lead:1', row('lead:1', 'done', 800)]] as const) : [])
    ])
    const kv = (k: string, v?: number) => (v === undefined ? {} : { [k]: v })
    attachRuntimeWorktreeAgentRows({
      summaries: new Map([['repo::/w', summary]]),
      rowSources,
      terminalTitleEvidenceByRow: new Map(),
      orchestrationByPaneKey: opts.orchestration ?? null,
      getSummary: () => summary,
      agentList: opts.agentList ?? null,
      hostMarks: marks && {
        acknowledgedAgentsByPaneKey: kv(PANE, marks.read),
        activityClearedAtByPaneKey: {
          ...kv(PANE, marks.cleared),
          ...kv('lead:1', marks.parentCleared)
        },
        manuallyUnreadTurnsByPaneKey: kv(PANE, marks.manual)
      }
    })
    return summary.agents?.find((r) => r.paneKey === PANE)?.activity
  }

  it('enforces windowless mark precedence, session boundaries, live-window authority, and orphan folding', () => {
    const view = (
      s: RuntimeWorktreeAgentSource['state'],
      m: Parameters<typeof windowlessActivity>[1],
      o?: Parameters<typeof windowlessActivity>[2]
    ) => {
      const v = windowlessActivity(s, m, o)
      return v?.listed ? [v.unread, v.clearable, v.sortAt] : v
    }
    expect(view('done', null)).toBeUndefined()
    expect(view('working', { manual: 900 })).toEqual([true, false, 900])
    expect(view('working', { read: 950, manual: 900 })).toEqual([false, false, 900])
    expect(view('done', { read: 950, manual: 900 })).toEqual([false, true, 900])
    expect(view('waiting', { cleared: 950 })).toEqual([true, false, 900])
    expect(view('waiting', {}, { restoredUnconfirmed: true })).toEqual([false, false, 900])
    expect(view('done', { cleared: 500 }, { attentionTurnAt: 0 })).toEqual([false, true, 900])
    expect(view('done', { cleared: 1_000 }, { attentionTurnAt: 0 })).toEqual({ listed: false })
    expect(view('done', { read: 500 }, { attentionTurnAt: 700 })).toEqual([true, true, 700])
    const live = { publishedAt: 1_500, verdicts: { [PANE]: listed({ unread: false }) } }
    expect(windowlessActivity('done', {}, { agentList: live })).toEqual(listed({ unread: false }))
    const orch = { [PANE]: { parentPaneKey: 'lead:1' } }
    const fold = (
      s: RuntimeWorktreeAgentSource['state'],
      m: { parentCleared?: number },
      parentInSources: boolean
    ) => {
      const v = windowlessActivity(s, m, { orchestration: orch, parentInSources })
      return v?.listed ? [v.childOf, v.foldedChild] : v
    }
    expect(fold('done', {}, true)).toEqual(['lead:1', true])
    expect(fold('working', {}, true)).toEqual(['lead:1', undefined])
    expect(fold('done', {}, false)).toEqual([undefined, undefined])
    expect(fold('done', { parentCleared: 1_000 }, true)).toEqual([undefined, undefined])
  })
})

describe('worktree.ps sidebarStatus for sleeping panes', () => {
  afterEach(() => vi.useRealTimers())

  function runPs(
    status: RuntimeWorktreePsSummary['status'],
    hookSnapshots: AgentStatusIpcPayload[],
    liveTabIds: string[] = [],
    savedSleepPaneKeys?: ReadonlySet<string>
  ): RuntimeWorktreePsSummary {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: row attachment reads only worktreeId, status, and agents.
    const summary = {
      worktreeId: 'repo::/w',
      status,
      liveTerminalCount: liveTabIds.length,
      agents: []
    } as unknown as RuntimeWorktreePsSummary
    const sources = collectRuntimeWorktreePtyAgentSources({
      hookSnapshots,
      savedSleepPaneKeys,
      mirroredWorktreeIdByTabId: new Map(hookSnapshots.map((row) => [row.tabId!, 'repo::/w'])),
      connectedPtyEvidence: {
        tabIds: new Set(liveTabIds),
        paneKeys: new Set(),
        ptyIdByTerminalHandle: new Map(),
        terminalHandleByPaneKey: new Map()
      },
      screenMayHoldDialog: () => false
    })
    attachRuntimeWorktreeAgentRows({
      summaries: new Map([['repo::/w', summary]]),
      rowSources: new Map(sources.map((source) => [source.paneKey, source])),
      terminalTitleEvidenceByRow: new Map(),
      orchestrationByPaneKey: null,
      getSummary: () => summary
    })
    return summary
  }

  const snapshot = (
    tabId: string,
    overrides: Partial<AgentStatusIpcPayload> = {}
  ): AgentStatusIpcPayload => ({
    paneKey: `${tabId}:1`,
    tabId,
    worktreeId: 'repo::/w',
    connectionId: null,
    state: 'done',
    prompt: 'Finish',
    agentType: 'claude',
    stateStartedAt: 9_000,
    receivedAt: 10_000,
    ...overrides
  })

  it('keeps sleeping Done rows in agents while excluding them from sidebarStatus', () => {
    const slept = runPs('inactive', [snapshot('tab-1', { paneSleep: { ptyId: 'pty-1' } })])
    expect(slept.agents.map((row) => row.state)).toEqual(['done'])
    expect(slept.sidebarStatus).toBe('inactive')

    const savedSleep = runPs('inactive', [snapshot('tab-1')], [], new Set(['tab-1:1']))
    expect(savedSleep.agents.map((row) => row.state)).toEqual(['done'])
    expect(savedSleep.sidebarStatus).toBe('inactive')

    const awake = runPs('active', [snapshot('tab-1')], ['tab-1'])
    expect(awake.sidebarStatus).toBe('done')

    const mixed = runPs(
      'active',
      [snapshot('tab-1', { paneSleep: { ptyId: 'pty-1' } }), snapshot('tab-2')],
      ['tab-2']
    )
    expect(mixed.agents.map((row) => row.state)).toEqual(['done', 'done'])
    expect(mixed.sidebarStatus).toBe('done')
  })
})
