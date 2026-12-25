// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { useAgentRowConversationName } from '@/components/dashboard/rows/use-agent-row-conversation-name'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'

describe('surgical keyed subscription performance contracts', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  // Guards #54085: rows of a split tab re-rendered on every live title of their sibling pane.
  it('renders only the retitled pane of a split tab', () => {
    const leafIds = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002']
    const tab = {
      id: 'split-tab',
      ptyId: null,
      worktreeId: 'wt-split',
      title: '✳ First',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    useAppStore.setState({
      tabsByWorktree: { 'wt-split': [tab] },
      runtimePaneTitlesByTabId: { 'split-tab': { 1: '✳ First', 2: '✳ Second' } },
      terminalLayoutsByTabId: {
        'split-tab': {
          root: {
            type: 'split',
            direction: 'horizontal',
            first: { type: 'leaf', leafId: leafIds[0]! },
            second: { type: 'leaf', leafId: leafIds[1]! }
          },
          activeLeafId: leafIds[0]!,
          expandedLeafId: null
        }
      }
    })
    const renders = [0, 0]
    const rows = leafIds.map((leafId, index) => {
      const paneKey = `split-tab:${leafId}`
      const row: DashboardAgentRow = {
        paneKey,
        tab,
        agentType: 'claude',
        state: 'done',
        startedAt: 1,
        rowSource: 'live',
        runtimePaneId: index + 1,
        entry: {
          paneKey,
          agentType: 'claude',
          state: 'done',
          prompt: '',
          stateStartedAt: 1,
          stateHistory: [],
          updatedAt: 1
        }
      }
      return renderHook(() => {
        renders[index]! += 1
        return useAgentRowConversationName(row)
      })
    })
    renders.fill(0)

    for (const title of ['✳ Alpha', '✳ Bravo', '✳ Charlie']) {
      act(() => {
        useAppStore.getState().setRuntimePaneTitle('split-tab', 1, title, { alsoTabTitle: true })
      })
    }

    expect(renders).toEqual([3, 0])
    expect(rows.map((row) => row.result.current)).toEqual(['Charlie', 'Second'])
  })
})
