// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { getDefaultUIState } from '../../../../shared/orca-profiles/constants'
import type { TopLevelView } from '../../../../shared/ui-chrome/ui-chrome-types'
import { useAppStore } from '../../store/index'
import type { AgentCliUpdateHost } from '../../store/slices/runtime-host-updates/agent-cli-updates'
import type { PreloadWindowKind } from '../../../../shared/window-ownership/window-identity-arguments'
import { useWorkspaceCleanupRunStore } from '../../components/workspace-cleanup/removal/run/workspace-cleanup-run-store'
import { makeFacetCandidate } from '../../components/workspace-cleanup/query/workspace-cleanup-facet.test.fixture'
import { AppNotificationCards } from './AppNotificationCards'
// Keep cold module transformation outside the DOM assertion timeout.
import '../../components/agent-cli-update/AgentCliUpdateCard'

vi.mock('../../components/star-nag/StarNagCard', () => ({
  StarNagCard: () => <div data-testid="star-nag-mounted" />
}))
vi.mock('../../components/unexpected-signout/UnexpectedSignoutCard', () => ({
  UnexpectedSignoutCard: () => <div data-testid="unexpected-signout-mounted" />
}))
vi.mock(
  '../../components/terminal-pane/provider-notices/codex-settings/CodexSharedSettingsNoticeCard',
  () => ({
    CodexSharedSettingsNoticeCard: () => <div data-testid="codex-shared-settings-mounted" />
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

function setWindowKind(kind: PreloadWindowKind | undefined): void {
  const existingApi = Reflect.get(window, 'api')
  const apiRecord =
    typeof existingApi === 'object' && existingApi !== null ? { ...existingApi } : {}
  if (kind === undefined) {
    Reflect.deleteProperty(apiRecord, 'ownership')
    Reflect.deleteProperty(apiRecord, 'ui')
    Reflect.set(window, 'api', apiRecord)
    return
  }
  Reflect.set(window, 'api', {
    ...apiRecord,
    ui: { set: vi.fn(async () => {}) },
    ownership: {
      windowKey: kind === 'main' ? 'main' : `${kind}-1`,
      windowKind: kind
    }
  })
}

type RenderCardsOptions = {
  activeView?: TopLevelView
  shouldMountUpdateCard?: boolean
  chatUiHereCornerCardOpen?: boolean
  onboardingClosedAt?: number | null
}

const cardsEl = (options: TopLevelView | RenderCardsOptions = 'terminal') => {
  const resolved: RenderCardsOptions =
    typeof options === 'string' ? { activeView: options } : options
  return (
    <AppNotificationCards
      activeView={resolved.activeView ?? 'terminal'}
      shouldMountUpdateCard={resolved.shouldMountUpdateCard ?? false}
      chatUiHereCornerCardOpen={resolved.chatUiHereCornerCardOpen ?? false}
      onChatUiHereCornerCardClose={() => {}}
      onboardingClosedAt={
        resolved.onboardingClosedAt === undefined ? 0 : resolved.onboardingClosedAt
      }
    />
  )
}

const renderCards = (options: TopLevelView | RenderCardsOptions = 'terminal') =>
  render(cardsEl(options))

describe('AppNotificationCards AgentCliUpdateCard', () => {
  beforeEach(() => {
    window.localStorage.clear()
    setWindowKind('main')
    useAppStore.setState(initial, true)
    useWorkspaceCleanupRunStore.setState({ run: null, minimized: false })
  })

  afterEach(() => {
    cleanup()
    window.localStorage.clear()
    setWindowKind(undefined)
    useAppStore.setState(initial, true)
    useWorkspaceCleanupRunStore.setState({ run: null, minimized: false })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('suppresses toast only when status bar is visible, not when only workspace sidebar is open', async () => {
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem')
    const hosts = new Map<string, AgentCliUpdateHost>([['', { updates: [CODEX_UPDATE], runs: {} }]])
    useAppStore.setState({ sidebarOpen: false, statusBarVisible: true, agentCliUpdates: hosts })
    renderCards('terminal')
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
    expect(getItemSpy).not.toHaveBeenCalledWith('orca.agentCliUpdateCard.v1')
    act(() => useAppStore.setState({ sidebarOpen: true, statusBarVisible: false }))
    expect(await screen.findByRole('complementary', { name: 'Agent CLI updates' })).toBeTruthy()
    act(() => useAppStore.setState({ sidebarOpen: true, statusBarVisible: true }))
    expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
  })

  it('allows remote reminders when this computer is off', async () => {
    useAppStore.setState({
      sidebarOpen: false,
      statusBarVisible: false,
      settings: createGlobalSettingsFixture({ agentCliUpdateMode: 'off' }),
      agentCliUpdates: new Map([['remote', { updates: [CODEX_UPDATE], runs: {} }]])
    })
    renderCards()
    expect(await screen.findByRole('complementary', { name: 'Agent CLI updates' })).toBeTruthy()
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
    expect(screen.getByRole('button', { name: 'Minimize to status bar' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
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
    // Acting on Update persists the offered keys immediately so other windows clear stale offers.
    const saved = JSON.parse(window.localStorage.getItem('orca.agentCliUpdateCard.v1') ?? 'null')
    expect(saved?.seen).toEqual(['\ncodex\n0.115.0'])
    expect(screen.getByRole('button', { name: 'Minimize to status bar' })).toBeTruthy()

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
    expect(screen.queryByRole('button', { name: 'Minimize to status bar' })).toBeNull()

    act(() => {
      useAppStore.getState().clearAgentCliUpdates()
    })

    await waitFor(() => {
      expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
    })
  })
  it.each<PreloadWindowKind>(['workspace', 'project', 'bot', 'tab'])(
    'omits all app-wide cards in %s windows while keeping WorkspaceCleanupRunCard',
    async (kind) => {
      setWindowKind(kind)
      useAppStore.setState({
        agentCliUpdates: new Map<string, AgentCliUpdateHost>([
          ['', { updates: [CODEX_UPDATE], runs: {} }]
        ]),
        updateStatus: { state: 'available', version: '1.5.0', changelog: null },
        dismissedUpdateVersion: null,
        updateCardCollapsed: false,
        updateReassuranceSeen: true,
        statusBarVisible: true
      })
      useWorkspaceCleanupRunStore
        .getState()
        .startRun([makeFacetCandidate({ worktreeId: 'repo-1::/repo/a', displayName: 'a' })])

      renderCards({ shouldMountUpdateCard: true, chatUiHereCornerCardOpen: true })
      await act(async () => {
        await Promise.resolve()
      })

      expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
      expect(screen.queryByRole('complementary', { name: 'Update available' })).toBeNull()
      expect(screen.queryByText('Chat UI is here')).toBeNull()
      expect(screen.queryByTestId('star-nag-mounted')).toBeNull()
      expect(screen.queryByTestId('unexpected-signout-mounted')).toBeNull()
      expect(screen.queryByTestId('codex-shared-settings-mounted')).toBeNull()

      const cleanupCard = await screen.findByRole('group', { name: 'Deleting workspaces' })
      expect(cleanupCard).toBeTruthy()
      if (kind === 'workspace' || kind === 'tab') {
        expect(screen.queryByRole('button', { name: 'Minimize' })).toBeNull()
      } else {
        expect(screen.getByRole('button', { name: 'Minimize' })).toBeTruthy()
      }
    }
  )

  it('clears AgentCliUpdateCard live when another window writes dismissal memory to localStorage', async () => {
    useAppStore.setState({
      sidebarOpen: false,
      statusBarVisible: false,
      agentCliUpdates: new Map<string, AgentCliUpdateHost>([
        ['', { updates: [CODEX_UPDATE], runs: {} }]
      ])
    })

    renderCards()
    await screen.findByRole('complementary', { name: 'Agent CLI updates' })

    // Unrelated storage keys do not dismiss the card.
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'orca.unrelated.key',
          newValue: '1'
        })
      )
    })
    expect(screen.getByRole('complementary', { name: 'Agent CLI updates' })).toBeTruthy()

    // Another window writing dismissal memory clears this card immediately on the storage event.
    const dismissed = JSON.stringify({ closedAt: 1_700_000_000_000, seen: ['\ncodex\n0.115.0'] })
    act(() => {
      window.localStorage.setItem('orca.agentCliUpdateCard.v1', dismissed)
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'orca.agentCliUpdateCard.v1',
          newValue: dismissed
        })
      )
    })

    await waitFor(() => {
      expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
    })
  })

  it('clears UpdateCard live when shared persisted UI syncs a dismissed version from main', async () => {
    useAppStore.setState({
      updateStatus: { state: 'available', version: '1.5.0', changelog: null },
      dismissedUpdateVersion: null,
      updateCardCollapsed: false,
      updateReassuranceSeen: true
    })

    renderCards({ shouldMountUpdateCard: true })
    await screen.findByRole('complementary', { name: 'Update available' })

    act(() => {
      useAppStore.getState().hydratePersistedUI(
        {
          ...getDefaultUIState(),
          dismissedUpdateVersion: '1.5.0'
        },
        'sync'
      )
    })

    await waitFor(() => {
      expect(screen.queryByRole('complementary', { name: 'Update available' })).toBeNull()
    })
  })

  it('minimizes the failed CLI update toast via the minimize button without a Later or Close button', async () => {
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
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Minimize to status bar' }))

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
      agentCliUpdates: new Map<string, AgentCliUpdateHost>([
        ['', { updates: [{ ...CODEX_UPDATE, agent: 'claude' }], runs: {} }]
      ]),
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
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(save).not.toHaveBeenCalled()
    cleanup()
    renderCards()
    expect(claimPrompt).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('complementary')).toBeNull()
  })
  it('holds the invitation until 48h after onboarding closed, keeping standard updates', async () => {
    const now = 1_800_000_000_000
    vi.useFakeTimers({ toFake: ['Date'], now })
    invite()
    cleanup()
    renderCards({ onboardingClosedAt: now - 47 * 60 * 60 * 1000 })
    expect(await screen.findByRole('complementary', { name: 'Agent CLI updates' })).toBeTruthy()
    expect(screen.queryByText('Auto-update agent CLIs?')).toBeNull()
    cleanup()
    renderCards({ onboardingClosedAt: null })
    expect(await screen.findByRole('complementary', { name: 'Agent CLI updates' })).toBeTruthy()
    expect(screen.queryByText('Auto-update agent CLIs?')).toBeNull()
    vi.useRealTimers()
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
    fireEvent.click(screen.getByRole('button', { name: 'Keep reminders' }))
    await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull())
    expect(save).toHaveBeenCalledWith({ agentCliUpdateMode: 'remind', checkAgentCliUpdates: true })
    expect(claimPrompt).toHaveBeenCalledTimes(1)
  })

  it('honors another window’s claim', async () => {
    const { claimPrompt } = invite(true, true, false)
    await screen.findByRole('button', { name: 'Update 1' })
    expect(claimPrompt).not.toHaveBeenCalled()
  })
  it('suppresses standard offer fallback after another window claims while status bar is visible', async () => {
    const { claimPrompt } = invite(true, true, true)
    act(() => useAppStore.setState({ statusBarVisible: true }))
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
      const key = 'orca.agentCliUpdateCard.v1'
      localStorage.setItem(
        key,
        JSON.stringify({ closedAt: 1_760_000_000_000, seen: ['\nclaude\n0.115.0'] })
      )
      window.dispatchEvent(new StorageEvent('storage', { key }))
    })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    fireEvent.focus(window)
    expect(claimPrompt).not.toHaveBeenCalled()
    expect(screen.queryByRole('complementary')).toBeNull()
  })
  it('falls back to the standard offer when the host declines the release', async () => {
    const { claimPrompt } = invite(false, false, false)
    claimPrompt.mockResolvedValue({ claimed: false })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    fireEvent.focus(window)
    await screen.findByRole('button', { name: 'Update 1' })
    expect(claimPrompt).toHaveBeenCalledTimes(1)
  })
})
