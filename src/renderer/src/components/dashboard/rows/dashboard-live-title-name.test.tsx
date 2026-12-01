// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { replaceTabBuckets } from '@/store/record-transitions/keyed-record-transitions'
import { useAgentRowConversationName } from './use-agent-row-conversation-name'
import { rowConversationName } from '../snapshot/dashboard-card-labels'
import { dashboardSnapshotReuseInputs } from '../snapshot/dashboard-snapshot-reuse'
import type { DashboardAgentRow } from './dashboard-agent-row'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

afterEach(() => {
  cleanup()
  useAppStore.setState((s) => ({
    tabsByWorktree: replaceTabBuckets<TerminalTab>(s.tabsByWorktree, [['wt-dash-live', []]]),
    unifiedTabsByWorktree: replaceTabBuckets<Tab>(s.unifiedTabsByWorktree, [['wt-dash-live', []]]),
    runtimePaneTitlesByTabId: {}
  }))
})

describe('dashboard live terminal title naming', () => {
  it('updates single-pane dashboard card and popout conversation names from keyed live terminal titles', () => {
    const tabId = 'tab-dash-live-1'
    const worktreeId = 'wt-dash-live'
    const tab: TerminalTab = {
      id: tabId,
      ptyId: 'pty-dash-live-1',
      worktreeId,
      title: '✳ Fix login',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    const unifiedTab: Tab = {
      id: `ut-${tabId}`,
      entityId: tabId,
      worktreeId,
      groupId: 'grp-1',
      contentType: 'terminal',
      label: '✳ Fix login',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    useAppStore.setState((s) => ({
      tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [[worktreeId, [tab]]]),
      unifiedTabsByWorktree: replaceTabBuckets(s.unifiedTabsByWorktree, [
        [worktreeId, [unifiedTab]]
      ]),
      runtimePaneTitlesByTabId: { [tabId]: { 1: '✳ Fix login' } }
    }))

    const row: DashboardAgentRow = {
      paneKey: `${tabId}:leaf-1`,
      tab,
      agentType: 'claude',
      state: 'done',
      startedAt: 100,
      rowSource: 'live',
      runtimePaneId: 1,
      entry: {
        paneKey: `${tabId}:leaf-1`,
        agentType: 'claude',
        state: 'done',
        prompt: '',
        stateStartedAt: 100,
        stateHistory: [],
        updatedAt: 100
      } as unknown as DashboardAgentRow['entry']
    }

    const emptyChatNames = new Map()
    const emptyRuntimeStatuses = new Map()
    const { result } = renderHook(() => useAgentRowConversationName(row))
    expect(result.current).toBe('Fix login')
    expect(
      rowConversationName(
        row,
        false,
        undefined,
        useAppStore.getState().runtimePaneTitlesByTabId[tabId],
        emptyChatNames,
        useAppStore.getState().unifiedTabsByWorktree
      )
    ).toBe('Fix login')

    const beforeReuse = dashboardSnapshotReuseInputs({
      ...useAppStore.getState(),
      runtimeStatusByEnvironmentId: emptyRuntimeStatuses,
      chatNames: emptyChatNames
    })

    let globalPubs = 0
    const unsub = useAppStore.subscribe(() => {
      globalPubs += 1
    })
    act(() => {
      useAppStore.getState().setRuntimePaneTitle(tabId, 1, '✳ Fix logout', { alsoTabTitle: true })
    })
    unsub()

    expect(globalPubs).toBe(0)
    expect(result.current).toBe('Fix logout')
    expect(
      rowConversationName(
        row,
        false,
        undefined,
        useAppStore.getState().runtimePaneTitlesByTabId[tabId],
        emptyChatNames,
        useAppStore.getState().unifiedTabsByWorktree
      )
    ).toBe('Fix logout')

    const afterReuse = dashboardSnapshotReuseInputs({
      ...useAppStore.getState(),
      runtimeStatusByEnvironmentId: emptyRuntimeStatuses,
      chatNames: emptyChatNames
    })
    expect(afterReuse).not.toEqual(beforeReuse)
  })
})
