// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '@/store/index'
import { dispatchWorkspaceTabCommand } from './workspace-tab-commands'

const chat: Tab = {
  id: 'tab-1',
  entityId: 'session-1',
  groupId: 'group-1',
  worktreeId: 'wt-1',
  contentType: 'agent-session',
  label: 'Chat',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 0,
  executionHostId: 'local'
}
const closeUnifiedTab = vi.fn(() => null)

function publish(tab: Tab): void {
  useAppStore.setState({ unifiedTabsByWorktree: { 'wt-1': [tab] } })
}

beforeEach(() => {
  closeUnifiedTab.mockClear()
  useAppStore.setState({
    closeUnifiedTab,
    pinnedTabCloseConfirm: null,
    settings: { confirmCloseUnpinnedTab: true, confirmClosePinnedTab: true } as never
  })
  publish(chat)
  dispatchWorkspaceTabCommand({
    type: 'close',
    target: { kind: 'tab', worktreeId: 'wt-1', tabId: chat.id },
    skipEmptyCheck: false
  })
})

describe('unpinned chat close prompt', () => {
  it('closes the session it was opened for', () => {
    expect(useAppStore.getState().pinnedTabCloseConfirm?.unpinned).toBe(true)
    useAppStore.getState().pinnedTabCloseConfirm?.onConfirm()
    expect(closeUnifiedTab).toHaveBeenCalledWith('tab-1')
  })

  it.each([{ entityId: 'session-2' }, { executionHostId: 'runtime:other' as const }])(
    'keeps a replacement session that reuses the tab ID: %o',
    (replacement) => {
      publish({ ...chat, ...replacement })
      useAppStore.getState().pinnedTabCloseConfirm?.onConfirm()
      expect(closeUnifiedTab).not.toHaveBeenCalled()
    }
  )

  it('asks again when the chat was pinned while the prompt was open', () => {
    const { pinnedTabCloseConfirm } = useAppStore.getState()
    publish({ ...chat, isPinned: true })
    useAppStore.setState({ pinnedTabCloseConfirm: null })
    pinnedTabCloseConfirm?.onConfirm()
    expect(closeUnifiedTab).not.toHaveBeenCalled()
    const next = useAppStore.getState().pinnedTabCloseConfirm
    expect(next).not.toBeNull()
    expect(next?.unpinned).toBeUndefined()
  })
})
