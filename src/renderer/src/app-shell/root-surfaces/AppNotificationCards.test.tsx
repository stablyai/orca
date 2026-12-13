// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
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
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ agentCliUpdateMode: 'remind' })
    })
  })

  afterEach(() => {
    cleanup()
    window.localStorage.clear()
    useAppStore.setState(initial, true)
    vi.unstubAllGlobals()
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
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull()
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
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()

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
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()

    act(() => {
      useAppStore.getState().clearAgentCliUpdates()
    })

    await waitFor(() => {
      expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
    })
  })

  it('dismisses the failed CLI update toast via the close button without a Later button', async () => {
    const runAgentCliUpdate = vi.fn(async () => {
      useAppStore.setState({
        agentCliUpdates: new Map<string, AgentCliUpdateHost>([
          [
            '',
            {
              updates: [CODEX_UPDATE],
              runs: {
                codex: { phase: 'failed', output: 'update failed', finishedAt: 1_760_000_000_000 }
              }
            }
          ]
        ])
      })
      return false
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
    fireEvent.click(await screen.findByRole('button', { name: 'Update 1' }))

    expect(
      (await screen.findByRole('complementary', { name: 'Agent CLI updates' })).textContent
    ).toContain('1 update failed')
    expect(screen.getByRole('button', { name: 'Retry 1' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    await waitFor(() => {
      expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
    })
  })

  function invite(seen = false, focused = true, sidebarOpen = true) {
    vi.spyOn(document, 'hasFocus').mockReturnValue(focused)
    const claimPrompt = vi.fn(async () => {
      useAppStore.setState({
        settings: createGlobalSettingsFixture({ agentCliAutoUpdatePromptSeen: true })
      })
      return { claimed: true }
    })
    vi.stubGlobal('api', { ...window.api, agentCliAutoUpdate: { claimPrompt } })
    const save = vi.fn(async () => {})
    useAppStore.setState({
      sidebarOpen,
      statusBarVisible: false,
      settings: createGlobalSettingsFixture({ agentCliAutoUpdatePromptSeen: seen }),
      agentCliUpdatePromptPending: true,
      updateSettingsOrThrow: save
    })
    renderCards()
    return { claimPrompt, save }
  }
  it('replaces the offer even with the app card suppressed, survives its own seen broadcast and closes once', async () => {
    const { claimPrompt, save } = invite()
    await screen.findByText('Auto-update agent CLIs?')
    expect(screen.queryByRole('button', { name: 'Update 1' })).toBeNull()
    const close = screen.getByRole('button', { name: 'Close' })
    expect(close.hasAttribute('data-close-button')).toBe(true)
    fireEvent.click(close)
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull())
    expect(save).toHaveBeenCalledWith({ agentCliUpdateMode: 'off', checkAgentCliUpdates: false })
    cleanup()
    renderCards()
    expect(claimPrompt).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('complementary')).toBeNull()
  })
  it('withdraws a claimed personal invitation when a team takes control', async () => {
    const { save } = invite()
    await screen.findByText('Auto-update agent CLIs?')
    act(() =>
      useAppStore.setState({
        orcaProfileAuthStatus: {
          activeProfileId: 'a',
          configured: true,
          persistence: 'memory-only',
          state: 'connected',
          cloud: { cloudProfileId: 'a', userId: 'a', email: 'person@example.com', linkedAt: 0 },
          capabilities: {
            refreshedAt: 0,
            flags: { team_settings: true },
            teamPolicy: { orgIds: ['a'], disableUpdates: true }
          }
        }
      })
    )
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(save).not.toHaveBeenCalled()
  })
  it('keeps a won invitation actionable when focus returns after the claim', async () => {
    const { claimPrompt, save } = invite(false, false)
    const claim = Promise.withResolvers<{ claimed: boolean }>()
    claimPrompt.mockReturnValueOnce(claim.promise)
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    fireEvent.focus(window)
    await waitFor(() => expect(claimPrompt).toHaveBeenCalledTimes(1))
    focus.mockReturnValue(false)
    fireEvent.blur(window)
    await act(async () => {
      useAppStore.setState({
        settings: createGlobalSettingsFixture({ agentCliAutoUpdatePromptSeen: true })
      })
      claim.resolve({ claimed: true })
    })
    focus.mockReturnValue(true)
    fireEvent.focus(window)
    fireEvent.click(screen.getByRole('button', { name: 'Update reminder' }))
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull())
    expect(save).toHaveBeenCalledWith({ agentCliUpdateMode: 'remind', checkAgentCliUpdates: true })
    expect(claimPrompt).toHaveBeenCalledTimes(1)
  })

  it('honors another window’s claim', async () => {
    const { claimPrompt } = invite(true, true, false)
    await waitFor(() => expect(useAppStore.getState().agentCliUpdatePromptPending).toBe(false))
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(claimPrompt).not.toHaveBeenCalled()
  })
  it('suppresses standard offer fallback after another window claims while sidebar is visible', async () => {
    const { claimPrompt } = invite(true, true, true)
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(claimPrompt).not.toHaveBeenCalled()
  })
  it('keeps the invitation actionable after a failed save', async () => {
    const { save } = invite()
    save.mockRejectedValueOnce(new Error('write failed'))
    fireEvent.click(await screen.findByRole('button', { name: 'Auto-update' }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Auto-update' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(save).toHaveBeenLastCalledWith({
      agentCliUpdateMode: 'auto',
      checkAgentCliUpdates: true
    })
    expect(save).toHaveBeenCalledTimes(2)
  })

  it('withdraws a background offer when the foreground window covers the release', async () => {
    const { claimPrompt } = invite(false, false)
    await act(async () => {})
    act(() => {
      useAppStore.setState({
        settings: createGlobalSettingsFixture({ agentCliAutoUpdatePromptSeen: true })
      })
    })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    fireEvent.focus(window)
    expect(claimPrompt).not.toHaveBeenCalled()
    expect(screen.queryByRole('complementary')).toBeNull()
  })
  it.each(['Off', 'Escape'])('persists Off on %s', async (action) => {
    const { save } = invite()
    const off = await screen.findByRole('button', { name: 'Off' })
    if (action === 'Escape') {
      fireEvent.keyDown(off, { key: 'Escape' })
    } else {
      fireEvent.click(off)
    }
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull())
    expect(save).toHaveBeenCalledWith({ agentCliUpdateMode: 'off', checkAgentCliUpdates: false })
    expect(useAppStore.getState().settings?.agentCliAutoUpdatePromptSeen).toBe(true)
  })
  it('stays quiet when the host declines the claim', async () => {
    const { claimPrompt } = invite(false, false, false)
    claimPrompt.mockResolvedValue({ claimed: false })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    fireEvent.focus(window)
    await waitFor(() => expect(useAppStore.getState().agentCliUpdatePromptPending).toBe(false))
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(claimPrompt).toHaveBeenCalledTimes(1)
  })
})
