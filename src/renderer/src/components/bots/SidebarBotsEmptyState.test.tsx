// @vitest-environment happy-dom
// Skip on the first-bot card turns bots off with the same switch as Settings › Bots › Enable bots,
// so turning that switch on always brings the sidebar's Bots section back.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { BotsSettingsPane } from '../settings/bots/BotsSettingsPane'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../settings/host-scope/settings-host-scope'
import { SidebarBotsSection } from './SidebarBotsSection'
import { resetSidebarBotsCardPitchForTest } from './sidebar-bots-card-pitch'

// The pane's per-computer and per-account groups read runtimes; only its Enable bots switch is under test.
vi.mock('../settings/bots/bot-settings-computers', () => ({
  useBotSettingsComputers: () => [],
  useBotSettingsAccounts: () => []
}))
// No bot, group or share anywhere: the state the first-bot card is shown in.
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => ({ bots: [], groups: [], threadReplies: true })
}))

let settings: GlobalSettings
const decline = async (): Promise<boolean> => false

beforeEach(() => {
  settings = getDefaultSettings('/fixture')
  useAppStore.setState({
    settings,
    persistedUIReady: true,
    onboardingSettled: true,
    markFeatureTipsSeen: (ids) =>
      useAppStore.setState((s) => ({
        featureTipsSeenIds: [...new Set([...s.featureTipsSeenIds, ...ids])]
      })),
    updateSettings: async (updates) => {
      settings = { ...settings, ...updates }
      useAppStore.setState({ settings })
    }
  })
})

afterEach(() => {
  cleanup()
  resetSidebarBotsCardPitchForTest()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

// The sidebar shows the Bots section exactly while bots are enabled (sidebar/index.tsx).
function botsShown(): boolean {
  return selectBotsEnabled(useAppStore.getState())
}

function renderSidebarBots(): void {
  render(
    <ConfirmationDialogContext.Provider value={decline}>
      <TooltipProvider>
        {botsShown() ? <SidebarBotsSection onOpenBot={() => {}} /> : null}
      </TooltipProvider>
    </ConfirmationDialogContext.Provider>
  )
}

function renderEnableBots(): HTMLElement {
  render(
    <TooltipProvider>
      <BotsSettingsPane
        settings={settings}
        updateSettings={(updates) => void useAppStore.getState().updateSettings(updates)}
        updateCleanupSettings={() => {}}
        cleanupHostScope={LOCAL_SETTINGS_HOST_SCOPE}
      />
    </TooltipProvider>
  )
  return screen.getByRole('switch', { name: 'Enable bots' })
}

async function skipFromCard(how: 'skip' | 'hide'): Promise<void> {
  renderSidebarBots()
  // The card shows once the list read has answered with no bot.
  await screen.findByText('Your AI teammate')
  if (how === 'skip') {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    })
  } else {
    fireEvent.contextMenu(screen.getByText('Your AI teammate'))
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Hide from sidebar' }))
    })
  }
  cleanup()
}

it.each(['skip', 'hide'] as const)(
  '%s on the first-bot card turns Enable bots off, and turning it on brings the card back',
  async (how) => {
    await skipFromCard(how)
    expect(settings.botsEnabled).toBe(false)
    expect(botsShown()).toBe(false)

    const enable = renderEnableBots()
    expect(enable.getAttribute('aria-checked')).toBe('false')
    await act(async () => {
      fireEvent.click(enable)
    })
    expect(settings.botsEnabled).toBe(true)
    expect(botsShown()).toBe(true)
    cleanup()

    renderSidebarBots()
    expect(await screen.findByText('Your AI teammate')).toBeTruthy()
  }
)

it('offers no Skip or Hide on a web client, which has no Bots settings page to turn bots back on', async () => {
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  try {
    renderSidebarBots()
    await screen.findByText('Your AI teammate')
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull()
    fireEvent.contextMenu(screen.getByText('Your AI teammate'))
    expect(screen.queryByRole('menuitem', { name: 'Hide from sidebar' })).toBeNull()
    expect(settings.botsEnabled).not.toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('turning Enable bots off still hides the Bots section', async () => {
  const enable = renderEnableBots()
  expect(enable.getAttribute('aria-checked')).toBe('true')
  await act(async () => {
    fireEvent.click(enable)
  })
  expect(settings.botsEnabled).toBe(false)
  expect(botsShown()).toBe(false)
})

it('shows only a quiet New bot row until onboarding settles, and after the Bots tip already pitched', async () => {
  useAppStore.setState({ onboardingSettled: false })
  renderSidebarBots()
  expect(await screen.findByRole('button', { name: 'New bot' })).toBeTruthy()
  expect(screen.queryByText('Your AI teammate')).toBeNull()
  cleanup()

  useAppStore.setState({ onboardingSettled: true, featureTipsSeenIds: ['bots-teammate'] })
  renderSidebarBots()
  expect(await screen.findByRole('button', { name: 'New bot' })).toBeTruthy()
  expect(screen.queryByText('Your AI teammate')).toBeNull()
})
