// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { useAppShortcutActions } from '@/hooks/app-commands/use-app-shortcut-actions'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { handlePluginViewRequest } from './plugin-view-request-handler'

const initial = useAppStore.getInitialState()
const read = () => handlePluginViewRequest({ kind: 'read-right-sidebar', requestId: 'read' })
const close = (expiresAt = 20_000) =>
  handlePluginViewRequest({
    kind: 'set-right-sidebar-open',
    requestId: 'close',
    open: false,
    expiresAt
  })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(10_000)
})

afterEach(() => {
  vi.useRealTimers()
  useAppStore.setState(initial, true)
})

it('reads current visibility and skips the store write when a close is repeated', async () => {
  useAppStore.setState({
    activeView: 'terminal',
    rightSidebarOpen: true,
    rightSidebarTab: 'checks'
  })
  expect(await read()).toMatchObject({ ok: true, rightSidebar: { open: true } })
  expect(await close()).toMatchObject({ ok: true, rightSidebar: { open: false, changed: true } })
  const closed = useAppStore.getState()
  expect(closed.rightSidebarTab).toBe('checks')
  expect(await close()).toMatchObject({ ok: true, rightSidebar: { open: false, changed: false } })
  expect(await read()).toMatchObject({ ok: true, rightSidebar: { open: false } })
  expect(useAppStore.getState()).toBe(closed)
})

it('refuses a suppressed page even for a no-op and a queued close after its deadline', async () => {
  useAppStore.setState({ activeView: 'settings', rightSidebarOpen: false })
  expect(await read()).toMatchObject({ ok: false, code: 'action_unavailable' })
  expect(await close()).toMatchObject({ ok: false, code: 'action_unavailable' })
  useAppStore.setState({ activeView: 'terminal', rightSidebarOpen: true })
  expect(await close(10_000)).toMatchObject({ ok: false, code: 'action_unavailable' })
  expect(useAppStore.getState().rightSidebarOpen).toBe(true)
})

it('keeps the built-in plugin toggle reversible without saving it as a personal shortcut', () => {
  publishBots([makeTestBot({ id: 'bot-1', folderWorkspaceId: 'notes' })])
  const { result, unmount } = renderHook(() => useAppShortcutActions())
  try {
    useAppStore.setState({ activeWorktreeId: folderWorkspaceKey('notes'), rightSidebarOpen: true })
    result.current.toggleRightSidebar(true)
    expect(useAppStore.getState().rightSidebarOpen).toBe(false)
    expect(window.localStorage.getItem('orca.bots.panelClosed')).toBeNull()
    result.current.toggleRightSidebar(true)
    expect(useAppStore.getState().rightSidebarOpen).toBe(true)
    result.current.toggleRightSidebar()
    expect(window.localStorage.getItem('orca.bots.panelClosed')).toBe('["bot-1"]')
  } finally {
    unmount()
    publishBots([])
    window.localStorage.removeItem('orca.bots.panelClosed')
  }
})
