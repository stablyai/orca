// @vitest-environment happy-dom
import { act } from 'react'
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { createWorktreePaletteRequestGuard } from '@/lib/workspace/search/worktrees/worktree-palette-create-action'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import {
  makeFolderWorkspace,
  makeGroup,
  makeUnifiedTab
} from '../worktree-jump-palette-test-fixtures'
import { useWorktreeJumpPaletteLocalState } from './use-worktree-jump-palette-local-state'

it('opens unfiltered from a remote workspace or bot even with a sidebar host filter', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const workspaceId = 'repo::/project'
  const botKey = folderWorkspaceKey('home')
  const botTab = {
    ...makeUnifiedTab('bot-tab', botKey, 'bot-chat', 'Bot'),
    contentType: 'agent-session' as const,
    executionHostId: 'runtime:remote' as const
  }
  useAppStore.setState({
    activeModal: 'none',
    activeView: 'terminal',
    activeWorkspaceKey: worktreeWorkspaceKey(workspaceId),
    activeWorktreeId: workspaceId,
    activeWorkspaceExecutionHostId: 'runtime:remote',
    visibleWorkspaceHostIds: ['runtime:remote'],
    filterRepoIds: ['project'],
    folderWorkspaces: [makeFolderWorkspace({ id: 'home', executionHostId: 'runtime:remote' })],
    unifiedTabsByWorktree: { [botKey]: [botTab] },
    groupsByWorktree: { [botKey]: [makeGroup(botKey, [botTab.id])] },
    activeGroupIdByWorktree: { [botKey]: botTab.groupId }
  })
  const { result } = renderHook(() =>
    useWorktreeJumpPaletteLocalState({ createLookupGuard: createWorktreePaletteRequestGuard() })
  )
  const open = (state: Partial<AppState>) =>
    act(() => useAppStore.setState({ ...state, activeModal: 'worktree-palette', modalData: {} }))
  const empty = { hostIds: [], repoIds: [] }

  open({})
  expect(result.current.filterSelection).toEqual(empty)

  // A filter added inside Jump lasts only until it closes.
  act(() => result.current.setFilter({ hostIds: ['local'], repoIds: [] }))
  act(() => useAppStore.setState({ activeModal: 'none' }))
  open({
    activeWorkspaceKey: botKey,
    activeWorktreeId: botKey,
    activeWorkspaceExecutionHostId: null
  })
  expect(result.current.filterSelection).toEqual(empty)

  act(() => useAppStore.setState({ activeModal: 'none' }))
  open({ activeView: 'tasks' })
  expect(result.current.filterSelection).toEqual(empty)
})
