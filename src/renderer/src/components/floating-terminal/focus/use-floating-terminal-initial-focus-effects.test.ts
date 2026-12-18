// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useTabBarCreateMenuShell } from '@/components/tab-bar/create-menu/use-tab-bar-create-menu-shell'
import { activeTerminalId } from '@/components/tab-bar/create-menu/new-tab-menu-terminal-focus'
import { useAppStore } from '@/store/index'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { FLOATING_TERMINAL_WORKTREE_ID as worktreeId } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { useFloatingTerminalInitialFocusEffects } from './use-floating-terminal-initial-focus-effects'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  document.body.replaceChildren()
  vi.useRealTimers()
})

it('keeps an open floating panel under the menu reservation until the next panel open', () => {
  vi.useFakeTimers()
  const panel = document.body.appendChild(document.createElement('div'))
  const id = 'new'
  panel.dataset.terminalTabId = id
  const pane = panel.appendChild(document.createElement('div'))
  pane.dataset.leafId = 'leaf'
  const helper = pane.appendChild(document.createElement('textarea'))
  helper.className = 'xterm-helper-textarea'
  const panelRef = { current: panel }
  const menu = renderHook(() => useTabBarCreateMenuShell(worktreeId)).result.current
  const { rerender } = renderHook(
    (open) =>
      useFloatingTerminalInitialFocusEffects({
        activeTerminalId: activeTerminalId(worktreeId),
        hasVisibleFloatingTabs: true,
        panelRef,
        open
      }),
    { initialProps: true }
  )
  menu.queueNewActiveTerminalFocusAfterNewTabMenuClose()
  useAppStore.setState({
    activeGroupIdByWorktree: { [worktreeId]: 'g' },
    groupsByWorktree: {
      [worktreeId]: [makeTabGroup({ id: 'g', worktreeId, activeTabId: id, tabOrder: [id] })]
    },
    unifiedTabsByWorktree: { [worktreeId]: [makeUnifiedTab({ id, worktreeId, groupId: 'g' })] }
  })
  rerender(true)
  const input = document.body.appendChild(document.createElement('input'))
  input.focus()
  const close = new Event('close', { cancelable: true })
  close.preventDefault()
  menu.handleNewTabMenuCloseAutoFocus(close, false)
  vi.runAllTimers()
  expect(document.activeElement).toBe(input)

  rerender(false)
  rerender(true)
  vi.runAllTimers()
  expect(document.activeElement).toBe(helper)
})
