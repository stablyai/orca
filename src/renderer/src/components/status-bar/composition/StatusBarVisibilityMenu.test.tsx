// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { useAppStore } from '../../../store/index'
import { getAntigravityStatusBarToggleSearchEntry } from '../../settings/appearance/appearance-status-bar-antigravity-toggle-search'
import { AppearanceStatusBarToggles } from '../../settings/appearance/AppearanceStatusBarToggles'
import { AntigravityUsageDisclaimerDialog } from '../usage/AntigravityUsageDisclaimerDialog'
import {
  getAntigravityStatusBarToggleAction,
  isAntigravityStatusBarToggleChecked
} from './status-bar-provider-visibility'
import { StatusBarVisibilityMenu } from './StatusBarVisibilityMenu'
import type { StatusBarController } from './use-status-bar-controller'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function buildController(overrides: Partial<StatusBarController> = {}): StatusBarController {
  return {
    antigravityDisclaimerOpen: false,
    antigravityUsageEnabled: false,
    anyFetching: false,
    anyVisible: false,
    canSignInFromUsageRow: () => false,
    detectedAgentIds: ['antigravity'],
    floatingTerminalActionLabel: 'Show Floating Workspace',
    floatingTerminalShortcut: null,
    handleConfirmEnableAntigravityUsage: () => {},
    handleDisableAntigravityUsage: () => {},
    handleManageAccounts: () => {},
    handleOpenProviderAccounts: () => {},
    handleRefresh: async () => {},
    handleRequestEnableAntigravityUsage: () => {},
    handleUsageDetails: () => {},
    handleUsageMenuOpenChange: () => {},
    hasVisibleUsageMeters: false,
    isEmptyUsageState: false,
    isRefreshing: false,
    menuOpen: true,
    menuPoint: { x: 0, y: 0 },
    ownerUsage: {
      owner: null,
      rateLimits: createEmptyRateLimitState(),
      accounts: null,
      remoteOwner: null,
      refreshRemote: null
    },
    petEnabled: false,
    recordFeatureInteraction: async () => {},
    remoteOwner: null,
    rosterProviders: [],
    setAntigravityDisclaimerOpen: () => {},
    setMenuOpen: () => {},
    setMenuPoint: () => {},
    setStatusBarUsageMode: () => {},
    showAntigravityUsageNotice: false,
    showEmptyUsageCta: false,
    showFloatingTerminalToggle: false,
    showFloatingWorkspaceAttentionDot: false,
    showGitBlame: false,
    showPorts: false,
    showResourceUsage: false,
    showSsh: false,
    statusBarItems: [],
    statusBarUsageMode: 'verbose',
    toggleStatusBarItem: () => {},
    usageMenuFocusHandoff: {
      reset: () => {},
      onPointerDownOutside: () => {},
      onCloseAutoFocus: () => {}
    },
    usageMenuOpen: false,
    usagePercentageDisplay: 'used',
    ...overrides
  }
}

it('toggles remote Antigravity visibility without requesting local opt-in when remote-owned', () => {
  const toggled: StatusBarItem[] = []
  let requestedLocalOptIn = false
  let disabledLocalPolling = false

  const baseRemote = {
    remoteOwner: { environmentId: 'env-remote', label: 'Build Server' },
    detectedAgentIds: null,
    antigravityUsageEnabled: false,
    handleRequestEnableAntigravityUsage: () => {
      requestedLocalOptIn = true
    },
    handleDisableAntigravityUsage: () => {
      disabledLocalPolling = true
    },
    toggleStatusBarItem: (item: StatusBarItem) => {
      toggled.push(item)
    }
  }

  // Case 1: Remote meter is currently visible while viewer's local opt-in is off.
  const { rerender } = render(
    <StatusBarVisibilityMenu
      controller={buildController({ ...baseRemote, statusBarItems: ['antigravity'] })}
    />
  )
  const item = screen.getByRole('menuitemcheckbox', { name: 'Antigravity Usage' })
  expect(item.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(item)
  expect(toggled).toEqual(['antigravity'])
  expect(requestedLocalOptIn).toBe(false)
  expect(disabledLocalPolling).toBe(false)

  // Case 2: Remote meter is hidden while viewer's local opt-in is off.
  rerender(
    <StatusBarVisibilityMenu controller={buildController({ ...baseRemote, statusBarItems: [] })} />
  )
  const hiddenItem = screen.getByRole('menuitemcheckbox', { name: 'Antigravity Usage' })
  expect(hiddenItem.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(hiddenItem)
  expect(toggled).toEqual(['antigravity', 'antigravity'])
  expect(requestedLocalOptIn).toBe(false)
  expect(disabledLocalPolling).toBe(false)
})

it('disables local Antigravity polling when unchecked in the local status-bar visibility menu', () => {
  const toggled: StatusBarItem[] = []
  let disabledLocalPolling = false
  let requestedLocalOptIn = false

  render(
    <StatusBarVisibilityMenu
      controller={buildController({
        remoteOwner: null,
        detectedAgentIds: ['antigravity'],
        antigravityUsageEnabled: true,
        statusBarItems: ['antigravity'],
        handleDisableAntigravityUsage: () => {
          disabledLocalPolling = true
        },
        handleRequestEnableAntigravityUsage: () => {
          requestedLocalOptIn = true
        },
        toggleStatusBarItem: (item) => {
          toggled.push(item)
        }
      })}
    />
  )

  const item = screen.getByRole('menuitemcheckbox', { name: 'Antigravity Usage' })
  expect(item.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(item)

  expect(disabledLocalPolling).toBe(true)
  expect(requestedLocalOptIn).toBe(false)
  expect(toggled).toEqual(['antigravity'])
})

it('disables local Antigravity polling when toggled off in Appearance status-bar toggles', () => {
  const settingsUpdates: Record<string, unknown>[] = []
  const toggled: StatusBarItem[] = []
  const originalState = useAppStore.getState()
  const settings = { ...getDefaultSettings('/tmp'), antigravityUsageEnabled: true }
  useAppStore.setState({
    settings,
    statusBarItems: ['antigravity'],
    updateSettings: async (updates) => {
      settingsUpdates.push(updates)
    }
  })
  try {
    render(
      <AppearanceStatusBarToggles
        toggles={[getAntigravityStatusBarToggleSearchEntry()]}
        settings={settings}
        statusBarItems={['antigravity']}
        toggleStatusBarItem={(item) => toggled.push(item)}
        recordFeatureInteraction={() => {}}
      />
    )
    const toggle = screen.getByRole('switch', { name: 'Antigravity usage' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle)

    expect(settingsUpdates).toEqual([{ antigravityUsageEnabled: false }])
    expect(toggled).toEqual(['antigravity'])
  } finally {
    useAppStore.setState(originalState)
  }
})

it('scopes the Antigravity usage disclaimer dialog to this device and its signed-in agy account', () => {
  render(<AntigravityUsageDisclaimerDialog open onOpenChange={() => {}} onConfirm={() => {}} />)

  const dialog = screen.getByRole('dialog')
  expect(dialog.textContent).toContain('this device')
  expect(dialog.textContent).toContain('agy')
  expect(dialog.textContent).toContain('remote hosts')
})

it('preserves local polling invariants across all remote and local Antigravity toggle states', () => {
  // Remote workspaces only control viewer chip visibility, never local opt-in or local polling.
  expect(
    isAntigravityStatusBarToggleChecked({
      remoteOwned: true,
      antigravityUsageEnabled: false,
      itemVisible: true
    })
  ).toBe(true)
  expect(
    getAntigravityStatusBarToggleAction({
      remoteOwned: true,
      antigravityUsageEnabled: false,
      itemVisible: false
    })
  ).toBe('toggle-item')
  expect(
    getAntigravityStatusBarToggleAction({
      remoteOwned: true,
      antigravityUsageEnabled: true,
      itemVisible: true
    })
  ).toBe('toggle-item')

  // Local workspaces gate turning on behind consent and stop polling when toggled off.
  expect(
    getAntigravityStatusBarToggleAction({
      remoteOwned: false,
      antigravityUsageEnabled: false,
      itemVisible: false
    })
  ).toBe('request-enable')
  expect(
    getAntigravityStatusBarToggleAction({
      remoteOwned: false,
      antigravityUsageEnabled: true,
      itemVisible: false
    })
  ).toBe('toggle-item')
  expect(
    getAntigravityStatusBarToggleAction({
      remoteOwned: false,
      antigravityUsageEnabled: true,
      itemVisible: true
    })
  ).toBe('disable-and-hide')
})
