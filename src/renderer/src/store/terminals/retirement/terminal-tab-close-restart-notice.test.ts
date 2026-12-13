// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'

describe('closeTab codex restart notice cleanup', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('removes the closed tab pane from codexRestartNoticeByPtyId and keeps other tabs', () => {
    vi.stubGlobal('window', {
      api: {
        pty: { kill: vi.fn(async () => undefined) }
      }
    })
    const worktreeId = 'repo::/wt'
    const closedTabId = 'tab-closed'
    const keptTabId = 'tab-kept'
    const closedPtyId = 'repo::/wt@@closed-codex'
    const keptPtyId = 'repo::/wt@@kept-codex'
    useAppStore.setState({
      tabsByWorktree: {
        [worktreeId]: [
          {
            id: closedTabId,
            worktreeId,
            title: 'Closed',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1,
            ptyId: closedPtyId
          },
          {
            id: keptTabId,
            worktreeId,
            title: 'Kept',
            customTitle: null,
            color: null,
            sortOrder: 1,
            createdAt: 2,
            ptyId: keptPtyId
          }
        ]
      },
      ptyIdsByTabId: {
        [closedTabId]: [closedPtyId],
        [keptTabId]: [keptPtyId]
      },
      codexRestartNoticeByPtyId: {
        [closedPtyId]: { previousAccountLabel: 'B', nextAccountLabel: 'C' },
        [keptPtyId]: { previousAccountLabel: 'B', nextAccountLabel: 'C' }
      },
      pendingPaneAccountRestarts: {
        [closedPtyId]: 'codex',
        [keptPtyId]: 'codex'
      }
    })

    useAppStore.getState().closeTab(closedTabId)

    const state = useAppStore.getState()
    expect(state.codexRestartNoticeByPtyId[closedPtyId]).toBeUndefined()
    expect(state.codexRestartNoticeByPtyId[keptPtyId]).toEqual({
      previousAccountLabel: 'B',
      nextAccountLabel: 'C'
    })
    expect(state.pendingPaneAccountRestarts[closedPtyId]).toBeUndefined()
    expect(state.pendingPaneAccountRestarts[keptPtyId]).toBe('codex')
  })
})
