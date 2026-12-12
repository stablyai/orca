// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import { useAppStore } from '../../store/index'
import type { AgentCliUpdateHost } from '../../store/slices/runtime-host-updates/agent-cli-updates'
import { AppNotificationCards } from './AppNotificationCards'

vi.mock('../../components/star-nag/StarNagCard', () => ({
  StarNagCard: () => null
}))
vi.mock('../../components/unexpected-signout/UnexpectedSignoutCard', () => ({
  UnexpectedSignoutCard: () => null
}))
vi.mock(
  '../../components/terminal-pane/provider-notices/codex-settings/CodexSharedSettingsNoticeCard',
  () => ({
    CodexSharedSettingsNoticeCard: () => null
  })
)

const initial = useAppStore.getState()

const CODEX_UPDATE = {
  agent: 'codex' as const,
  installedVersion: '0.114.0',
  latestVersion: '0.115.0',
  command: 'npm install -g @openai/codex@latest',
  runnable: true
}

const cardsEl = (activeView: TopLevelView = 'terminal') => (
  <AppNotificationCards
    activeView={activeView}
    shouldMountUpdateCard={false}
    chatUiHereCornerCardOpen={false}
    onChatUiHereCornerCardClose={() => {}}
  />
)
const renderCards = (activeView: TopLevelView = 'terminal') => render(cardsEl(activeView))

describe('AppNotificationCards AgentCliUpdateCard', () => {
  beforeEach(() => {
    window.localStorage.clear()
    useAppStore.setState(initial, true)
  })

  afterEach(() => {
    cleanup()
    window.localStorage.clear()
    useAppStore.setState(initial, true)
    vi.restoreAllMocks()
  })

  it('suppresses toast when workspace sidebar or status bar is visible, and falls back on full-page/AppRail views', async () => {
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem')
    const hosts = new Map<string, AgentCliUpdateHost>([['', { updates: [CODEX_UPDATE], runs: {} }]])
    useAppStore.setState({ sidebarOpen: true, statusBarVisible: false, agentCliUpdates: hosts })
    const { rerender } = renderCards('terminal')
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
    expect(getItemSpy).not.toHaveBeenCalledWith('orca.agentCliUpdateCard.v1')
    act(() => useAppStore.setState({ sidebarOpen: false, statusBarVisible: true }))
    expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
    act(() => useAppStore.setState({ sidebarOpen: true, statusBarVisible: false }))
    for (const view of ['settings', 'activity', 'space'] as const) {
      rerender(cardsEl(view))
      expect(await screen.findByRole('complementary', { name: 'Agent CLI updates' })).toBeTruthy()
    }
    act(() =>
      useAppStore.setState({
        settings: {
          ...(useAppStore.getState().settings ?? getDefaultSettings('/tmp')),
          experimentalAppRail: true
        }
      })
    )
    rerender(cardsEl('tasks'))
    expect(await screen.findByRole('complementary', { name: 'Agent CLI updates' })).toBeTruthy()
    rerender(cardsEl('terminal'))
    expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
  })

  it('keeps AgentCliUpdateCard unmounted until agentCliUpdates has entries, then mounts fallback when sidebar and status bar are both hidden', async () => {
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem')
    useAppStore.setState({ sidebarOpen: false, statusBarVisible: false })

    renderCards()
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
    expect(getItemSpy).not.toHaveBeenCalledWith('orca.agentCliUpdateCard.v1')

    act(() => {
      useAppStore.setState({
        agentCliUpdates: new Map<string, AgentCliUpdateHost>([
          ['', { updates: [CODEX_UPDATE], runs: {} }]
        ])
      })
    })

    const card = await screen.findByRole('complementary', { name: 'Agent CLI updates' })
    expect(card.textContent).toContain('1 CLI update')
    expect(screen.getByRole('button', { name: 'Update 1' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Later' })).toBeTruthy()
  })

  it('stays mounted through the done view when an update settles and unmounts when cleared', async () => {
    const runAgentCliUpdate = vi.fn(async () => {
      useAppStore.setState({
        agentCliUpdates: new Map<string, AgentCliUpdateHost>([
          ['', { updates: [CODEX_UPDATE], runs: { codex: { phase: 'running' } } }]
        ])
      })
      return true
    })

    useAppStore.setState({
      sidebarOpen: false,
      statusBarVisible: false,
      agentCliUpdates: new Map<string, AgentCliUpdateHost>([
        ['', { updates: [CODEX_UPDATE], runs: {} }]
      ]),
      runAgentCliUpdate
    })

    renderCards()
    const updateButton = await screen.findByRole('button', { name: 'Update 1' })
    fireEvent.click(updateButton)

    expect(runAgentCliUpdate).toHaveBeenCalledWith({ kind: 'local' }, 'codex')
    expect(screen.getByRole('complementary', { name: 'Agent CLI updates' }).textContent).toContain(
      'Updating 1 of 1 CLI'
    )

    act(() => {
      useAppStore.setState({
        agentCliUpdates: new Map<string, AgentCliUpdateHost>([
          ['', { updates: [], runs: {}, updated: { codex: true } }]
        ])
      })
    })

    expect(screen.getByRole('complementary', { name: 'Agent CLI updates' }).textContent).toContain(
      '1 CLI updated'
    )

    act(() => {
      useAppStore.getState().clearAgentCliUpdates()
    })

    await waitFor(() => {
      expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
    })
  })
})
