import type { UsagePercentageDisplay } from '../../../../shared/agent-usage/display/usage-percentage-display'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { StatusBarController } from './composition/use-status-bar-controller'

/** A closed usage row with the given chips, for tests and the fixture screenshot. */
export function previewUsageController(
  rosterProviders: ProviderRateLimits[],
  usagePercentageDisplay: UsagePercentageDisplay = 'used'
): StatusBarController {
  return {
    antigravityDisclaimerOpen: false,
    antigravityUsageEnabled: false,
    anyFetching: false,
    anyVisible: true,
    canSignInFromUsageRow: () => false,
    detectedAgentIds: null,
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
    hasVisibleUsageMeters: rosterProviders.length > 0,
    isEmptyUsageState: false,
    isRefreshing: false,
    menuOpen: false,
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
    rosterProviders,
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
    usagePercentageDisplay
  }
}
