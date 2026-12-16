import { describe, expect, it } from 'vitest'
import type { AgentListVerdict } from '../../../../shared/agent-status/presentation/agent-list-status'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import { AgentListVerdictMirror } from '../../client/agent-list-verdict-mirror'
import { attachRuntimeWorktreeAgentRows, withFallbackActivity } from './runtime-worktree-agent-rows'
import type { RuntimeWorktreeAgentSource } from './runtime-worktree-agent-source'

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
    expect(heard).toEqual([new Set([PANE]), null])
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
})

describe('worktree.ps rows with no desktop window', () => {
  function windowlessRow(
    state: RuntimeWorktreeAgentSource['state'],
    marks: { read?: number; cleared?: number; manual?: number } | null,
    extra: Partial<RuntimeWorktreeAgentSource> = {}
  ) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields row attachment reads.
    const summary = { worktreeId: 'repo::/w', agents: [] } as unknown as RuntimeWorktreePsSummary
    const source: RuntimeWorktreeAgentSource = {
      paneKey: PANE,
      connectionId: null,
      worktreeId: 'repo::/w',
      state,
      agentType: 'codex',
      prompt: 'Fix the build',
      lastAssistantMessage: null,
      toolName: null,
      toolInput: null,
      interrupted: false,
      stateStartedAt: 900,
      updatedAt: 1_000,
      ...extra
    }
    attachRuntimeWorktreeAgentRows({
      summaries: new Map([['repo::/w', summary]]),
      rowSources: new Map([[PANE, source]]),
      terminalTitleEvidenceByRow: new Map(),
      orchestrationByPaneKey: null,
      getSummary: () => summary,
      agentList: null,
      hostMarks: marks && {
        acknowledgedAgentsByPaneKey: marks.read === undefined ? {} : { [PANE]: marks.read },
        activityClearedAtByPaneKey: marks.cleared === undefined ? {} : { [PANE]: marks.cleared },
        manuallyUnreadTurnsByPaneKey: marks.manual === undefined ? {} : { [PANE]: marks.manual }
      }
    })
    const row = summary.agents?.[0]
    return { unread: row?.unread, clearable: row?.clearable, cleared: row?.cleared }
  }

  it('reads unread from the read cutoff, so dropping it marks the turn unread again', () => {
    expect(windowlessRow('done', { read: 900 }).unread).toBe(false)
    expect(windowlessRow('done', {}).unread).toBe(true)
  })

  it('reads a manual unread of the current turn, a working one included, until the turn moves on', () => {
    expect(windowlessRow('working', { manual: 900 }).unread).toBe(true)
    expect(windowlessRow('done', { read: 950, manual: 900 }).unread).toBe(true)
    expect(windowlessRow('done', { read: 950, manual: 800 }).unread).toBe(false)
  })

  it('claims nothing without the host marks (a window, or a teammate)', () => {
    expect(windowlessRow('done', null)).toEqual({
      unread: undefined,
      clearable: undefined,
      cleared: undefined
    })
  })

  it('keeps a session-boundary idle at the turn it displaced, so a fresh session is not unread', () => {
    expect(windowlessRow('done', {}, { attentionTurnAt: 0 })).toMatchObject({
      unread: false,
      clearable: true,
      cleared: undefined
    })
    expect(windowlessRow('done', { read: 500 }, { attentionTurnAt: 700 }).unread).toBe(true)
    expect(windowlessRow('done', { cleared: 800 }, { attentionTurnAt: 700 }).cleared).toBe(true)
  })

  it('offers Clear on a settled turn and hides it until a newer turn', () => {
    expect(windowlessRow('done', {})).toMatchObject({ clearable: true, cleared: undefined })
    expect(windowlessRow('done', { cleared: 950 })).toMatchObject({ cleared: true })
    expect(windowlessRow('done', { cleared: 800 }).cleared).toBeUndefined()
    expect(windowlessRow('working', { cleared: 950 })).toMatchObject({
      clearable: undefined,
      cleared: undefined
    })
  })
})
