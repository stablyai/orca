import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildTerminalSubagentHeaderEntries,
  closeTerminalSubagentView,
  openTerminalSubagentFromRow,
  readTerminalSubagentView,
  reconcileTerminalSubagentViewWithParent,
  resolveTerminalSubagentTranscriptTarget,
  type TerminalSubagentParentSlice,
  type TerminalSubagentRowSlice
} from './terminal-subagent-view-state'

const PANE_KEY = 'tab-1:leaf-1'

function makeRow(overrides: Partial<TerminalSubagentRowSlice> = {}): TerminalSubagentRowSlice {
  return {
    id: 'FixP4',
    providerId: 'FixP4',
    name: 'Audit row state',
    agentType: 'task',
    firstObservedAt: 1_700_000_000_000,
    settled: false,
    displayState: 'working',
    ...overrides
  }
}

describe('terminal-subagent-view-state', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_001_000)
    closeTerminalSubagentView(PANE_KEY)
  })

  afterEach(() => {
    closeTerminalSubagentView(PANE_KEY)
    vi.useRealTimers()
  })

  it('derives POSIX and Windows OMP subagent transcript paths when the child path is omitted', () => {
    const posixParent: TerminalSubagentParentSlice = {
      agentType: 'omp',
      providerSession: {
        key: 'session_id',
        id: 'parent-1',
        transcriptPath:
          '/home/dan/.omp/agent/sessions/--repo--/2026-12-02T17-00-00-000Z_parent-1.jsonl'
      },
      subagents: [
        {
          id: 'FixP4',
          description: 'Audit row state',
          agentType: 'task',
          state: 'working',
          startedAt: 1_700_000_000_000
        }
      ]
    }
    expect(openTerminalSubagentFromRow(PANE_KEY, posixParent, makeRow())).toBe(true)
    const posixView = readTerminalSubagentView(PANE_KEY)!
    expect(
      resolveTerminalSubagentTranscriptTarget({
        parentAgentType: posixView.parentAgentType,
        parentSessionId: posixView.parentSessionId,
        parentTranscriptPath: posixView.parentTranscriptPath,
        agentId: posixView.agentId,
        childTranscriptPath: posixView.knownById.get(posixView.agentId)?.transcriptPath
      })
    ).toEqual({
      sessionId: 'parent-1::subagent::FixP4',
      transcriptPath:
        '/home/dan/.omp/agent/sessions/--repo--/2026-12-02T17-00-00-000Z_parent-1/FixP4.jsonl'
    })

    closeTerminalSubagentView(PANE_KEY)

    const posixBackslashParent: TerminalSubagentParentSlice = {
      agentType: 'omp',
      providerSession: {
        key: 'session_id',
        id: 'parent-1',
        transcriptPath: '/tmp/project\\name/2026-12-02T17-00-00-000Z_parent-1.jsonl'
      },
      subagents: posixParent.subagents
    }
    expect(openTerminalSubagentFromRow(PANE_KEY, posixBackslashParent, makeRow())).toBe(true)
    const posixBackslashView = readTerminalSubagentView(PANE_KEY)!
    expect(
      resolveTerminalSubagentTranscriptTarget({
        parentAgentType: posixBackslashView.parentAgentType,
        parentSessionId: posixBackslashView.parentSessionId,
        parentTranscriptPath: posixBackslashView.parentTranscriptPath,
        agentId: posixBackslashView.agentId
      })
    ).toEqual({
      sessionId: 'parent-1::subagent::FixP4',
      transcriptPath: '/tmp/project\\name/2026-12-02T17-00-00-000Z_parent-1/FixP4.jsonl'
    })

    closeTerminalSubagentView(PANE_KEY)

    const windowsParent: TerminalSubagentParentSlice = {
      agentType: 'omp',
      providerSession: {
        key: 'session_id',
        id: 'parent-1',
        transcriptPath:
          'C:\\Users\\dan\\.omp\\agent\\sessions\\--repo--\\2026-12-02T17-00-00-000Z_parent-1.jsonl'
      },
      subagents: [
        {
          id: 'FixP4',
          description: 'Audit row state',
          agentType: 'task',
          state: 'working',
          startedAt: 1_700_000_000_000
        }
      ]
    }
    expect(openTerminalSubagentFromRow(PANE_KEY, windowsParent, makeRow())).toBe(true)
    const windowsView = readTerminalSubagentView(PANE_KEY)!
    expect(
      resolveTerminalSubagentTranscriptTarget({
        parentAgentType: windowsView.parentAgentType,
        parentSessionId: windowsView.parentSessionId,
        parentTranscriptPath: windowsView.parentTranscriptPath,
        agentId: windowsView.agentId,
        childTranscriptPath: windowsView.knownById.get(windowsView.agentId)?.transcriptPath
      })
    ).toEqual({
      sessionId: 'parent-1::subagent::FixP4',
      transcriptPath:
        'C:\\Users\\dan\\.omp\\agent\\sessions\\--repo--\\2026-12-02T17-00-00-000Z_parent-1\\FixP4.jsonl'
    })
  })

  it('retains finished subagents as completed across parent updates and closes on a new parent session', () => {
    const liveParent: TerminalSubagentParentSlice = {
      agentType: 'pi',
      providerSession: {
        key: 'session_id',
        id: 'pi-session-1',
        transcriptPath: '/home/dan/.pi/agent/sessions/pi-session-1.jsonl'
      },
      subagents: [
        {
          id: 'sub-a',
          description: 'Inspect parser',
          agentType: 'research',
          state: 'working',
          startedAt: 1_700_000_000_000,
          transcriptPath: '/home/dan/.pi/agent/sessions/pi-session-1/sub-a.jsonl'
        }
      ]
    }

    expect(
      openTerminalSubagentFromRow(
        PANE_KEY,
        liveParent,
        makeRow({
          id: 'sub-a',
          providerId: 'sub-a',
          name: 'Inspect parser',
          agentType: 'research',
          transcriptPath: '/home/dan/.pi/agent/sessions/pi-session-1/sub-a.jsonl'
        })
      )
    ).toBe(true)

    vi.setSystemTime(1_700_000_009_500)
    reconcileTerminalSubagentViewWithParent(PANE_KEY, {
      ...liveParent,
      subagents: [
        {
          id: 'sub-b',
          description: 'Write patch',
          agentType: 'task',
          state: 'working',
          startedAt: 1_700_000_009_000,
          transcriptPath: '/home/dan/.pi/agent/sessions/pi-session-1/sub-b.jsonl'
        }
      ]
    })

    const settledView = readTerminalSubagentView(PANE_KEY)
    expect(settledView?.agentId).toBe('sub-a')
    const entries = buildTerminalSubagentHeaderEntries(settledView!, 'Subagent')
    expect(entries.get('sub-a')).toEqual({
      id: 'sub-a',
      label: 'Inspect parser',
      agentType: 'research',
      state: 'completed',
      startedAt: 1_700_000_000_000,
      settledAt: 1_700_000_009_500
    })
    expect(entries.get('sub-b')).toEqual({
      id: 'sub-b',
      label: 'Write patch',
      agentType: 'task',
      state: 'working',
      startedAt: 1_700_000_009_000
    })

    reconcileTerminalSubagentViewWithParent(PANE_KEY, {
      ...liveParent,
      providerSession: {
        key: 'session_id',
        id: 'pi-session-2',
        transcriptPath: '/home/dan/.pi/agent/sessions/pi-session-2.jsonl'
      },
      subagents: undefined
    })
    expect(readTerminalSubagentView(PANE_KEY)).toBeNull()
  })
})
