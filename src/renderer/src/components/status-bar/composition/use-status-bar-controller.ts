import { runWithFinally } from '@/lib/run-with-finally'
import { useEffect, useRef, useState } from 'react'
import { useFloatingWorkspaceShortcutLabel } from '@/lib/keyboard/with-shortcut-hint'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFloatingWorkspaceHasUnread } from '../../../store/workspaces/floating/floating-workspace-unread-selector'
import {
  isPluginUsageProviderId,
  type PluginUsageProviderId,
  type ProviderRateLimits
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  usePluginUsageProviders,
  type ActivePluginUsageProvider
} from '@/store/plugins/usage-providers/plugin-usage-providers'
import { executePluginCommand } from '@/lib/plugins/commands/plugin-command-execution'
import { isPluginUsageProviderHiddenInStatusBar } from '#shared/status-bar/status-bar-plugin-usage-visibility'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { normalizeStatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import {
  isAntigravityStatusBarItemAvailable,
  isStatusBarItemAvailable,
  isZcodeStatusBarItemAvailable
} from './status-bar-agent-gating'
import {
  buildStatusBarUsageSettings,
  getVisibleUsageProvider,
  isAnyUsageProviderFetching,
  isUsageEmptyState
} from './status-bar-provider-visibility'
import {
  getUsageProviderAccountsSectionId,
  usageRowSignInOpensSettings
} from '../usage/usage-provider-settings-target'
import { useStatusBarMenuFocusHandoff } from '../usage/status-bar-menu-handoff'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import {
  getUsageOwnerHostScope,
  useOwnerUsageRateLimits
} from '../usage/use-owner-usage-rate-limits'
import { useProviderUsageRefresh } from '../usage/UsageRefreshButton'
import { useUsageMachine } from '../usage/use-usage-host-options'
import { usageAreaSurface } from '../../../../../shared/agent-usage/display/usage-machine'
import { sortUsageRosterProviders } from '../usage/usage-headline-sections'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

async function refreshPluginUsageProvider(
  providers: readonly ActivePluginUsageProvider[],
  providerId: PluginUsageProviderId
): Promise<void> {
  const entry = providers.find((candidate) => candidate.rateLimits.provider === providerId)
  if (!entry?.refreshCommand) {
    return
  }
  await executePluginCommand(entry.refreshCommand, 'plugin-palette')
}

function refreshAllPluginUsageProviders(
  providers: readonly ActivePluginUsageProvider[]
): Promise<void>[] {
  return providers
    .filter((entry) => entry.refreshCommand !== null)
    .map(async (entry) => {
      try {
        await executePluginCommand(entry.refreshCommand!, 'plugin-palette')
      } catch (error) {
        console.error(
          `Failed to refresh plugin usage provider ${entry.rateLimits.provider}:`,
          error
        )
      }
    })
}

export function useStatusBarController(floatingTerminalOpen: boolean) {
  const t = useTranslate()
  const floatingTerminalShortcut = useFloatingWorkspaceShortcutLabel('floatingTerminal.toggle')
  const localRateLimits = useAppStoreKey('rateLimits')
  // Why: with a remote account owner the agents run there, so its usage is the one to show.
  const usageMachine = useUsageMachine()
  const ownerUsage = useOwnerUsageRateLimits(localRateLimits, usageMachine.pickedHostId)
  const { rateLimits, remoteOwner, refreshRemote } = ownerUsage
  const remoteOwned = remoteOwner !== null
  const settings = useAppStoreKey('settings')
  const refreshRateLimits = appStoreActions.refreshRateLimits
  const refreshProviderUsage = appStoreActions.refreshProviderUsage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const openSettingsPage = appStoreActions.openSettingsPage
  const usagePercentageDisplay = normalizeUsagePercentageDisplay(
    useAppStoreKey('usagePercentageDisplay')
  )
  const statusBarUsageMode = normalizeStatusBarUsageMode(useAppStoreKey('statusBarUsageMode'))
  const [usageMenuOpen, setUsageMenuOpen] = useState(false)
  const usageMenuFocusHandoff = useStatusBarMenuFocusHandoff()
  const statusBarVisible = useAppStoreKey('statusBarVisible')
  const statusBarItems = useAppStoreKey('statusBarItems')
  const hiddenStatusBarPluginUsageProviders = useAppStoreKey('hiddenStatusBarPluginUsageProviders')
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  // Why: reuse the floating-button's unread dot so activity shows for either trigger location (see FloatingTerminalToggleButton).
  const hasFloatingUnread = useAppStore(selectFloatingWorkspaceHasUnread)
  const floatingTerminalEnabled = settings?.floatingTerminalEnabled === true
  const floatingTerminalTriggerLocation =
    settings?.floatingTerminalTriggerLocation ?? 'floating-button'
  // Why: gate per-CLI bars on PATH detection so an uninstalled agent isn't shown a noisy empty bar (auto re-shows when installed).
  const localDetectedAgentIds = useAppStoreKey('detectedAgentIds')
  // Why: PATH detection describes this viewer, not the remote host whose bars are shown.
  const detectedAgentIds = remoteOwned ? null : localDetectedAgentIds
  const { ensureDetectedAgents, toggleStatusBarItem, refreshDetectedAgents } = appStoreActions
  // Why: pet segment is driven purely by experimentalPet, not statusBarItems, to avoid double-toggling the surface.
  const petEnabled = useAppStoreKey('settings', (settings) => settings?.experimentalPet === true)
  const usageEmptyStateDismissed = useAppStoreKey('usageEmptyStateDismissed')
  const mountedRef = useRef(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuPoint, setMenuPoint] = useState({ x: 0, y: 0 })
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const closeMenu = (): void => setMenuOpen(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
    return () => window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
  }, [menuOpen])
  useEffect(() => {
    void ensureDetectedAgents()
  }, [ensureDetectedAgents])

  const hostScope = getUsageOwnerHostScope(remoteOwner)
  const localPluginUsageProviders = usePluginUsageProviders()
  // Why local only: plugin workers run on this desktop host, not on a paired remote owner.
  const pluginUsageProviders = remoteOwned ? [] : localPluginUsageProviders
  const { handleRefreshProvider, isProviderRefreshing: isProviderRefreshInFlight } =
    useProviderUsageRefresh({
      canRefresh: hostScope !== null,
      isAllRefreshing: isRefreshing,
      refreshRemote,
      refreshLocal: (provider) =>
        isPluginUsageProviderId(provider)
          ? refreshPluginUsageProvider(pluginUsageProviders, provider)
          : refreshProviderUsage(provider),
      refreshPluginProvider: (providerId) =>
        refreshPluginUsageProvider(pluginUsageProviders, providerId)
    })

  if (!statusBarVisible) {
    return null
  }

  const usageSettings = buildStatusBarUsageSettings({
    rateLimits,
    settings,
    remoteOwned,
    isWslOwner: remoteOwner?.wslDistro !== undefined,
    detectedAgentIds
  })
  const visibleUsage = (
    id: ProviderRateLimits['provider'],
    limits: ProviderRateLimits | null | undefined
  ): ProviderRateLimits | null => getVisibleUsageProvider(id, limits, usageSettings)
  const cliUsage = (
    id: 'claude' | 'codex' | 'gemini' | 'kimi' | 'grok' | 'muse',
    limits: ProviderRateLimits | null | undefined
  ): ProviderRateLimits | null =>
    isStatusBarItemAvailable(id, detectedAgentIds) ? visibleUsage(id, limits) : null
  const visibleAntigravity = visibleUsage('antigravity', rateLimits.antigravity)
  const antigravityAvailable = isAntigravityStatusBarItemAvailable(
    detectedAgentIds,
    visibleAntigravity,
    rateLimits.antigravityTarget,
    usageSettings.antigravityConfigured
  )
  const zcodeAvailable = isZcodeStatusBarItemAvailable(
    detectedAgentIds,
    rateLimits.zcodePlanApiKeyConfigured
  )
  // Every meter the bar can show, including the ones the user unchecked.
  const availableUsageProviders = [
    cliUsage('claude', rateLimits.claude),
    cliUsage('codex', rateLimits.codex),
    cliUsage('gemini', rateLimits.gemini),
    antigravityAvailable ? visibleAntigravity : null,
    // Credentials establish usage for providers without a CLI check, even when the CLI is absent from PATH.
    visibleUsage('opencode-go', rateLimits.opencodeGo),
    cliUsage('kimi', rateLimits.kimi),
    visibleUsage('minimax', rateLimits.minimax),
    cliUsage('grok', rateLimits.grok),
    visibleUsage('cursor', rateLimits.cursor),
    visibleUsage('copilot', rateLimits.copilot),
    zcodeAvailable ? visibleUsage('zcode', rateLimits.zcode) : null,
    cliUsage('muse', rateLimits.muse),
    visibleUsage('deepseek', rateLimits.deepseek),
    visibleUsage('mistral-vibe', rateLimits.mistralVibe),
    ...pluginUsageProviders.map((entry) => entry.rateLimits)
  ].filter((p): p is ProviderRateLimits => p !== null)
  const showSsh = statusBarItems.includes('ssh')
  const showResourceUsage = statusBarItems.includes('resource-usage')
  const showPorts = statusBarItems.includes('ports')
  const showGitBlame = statusBarItems.includes('git-blame')
  const showFloatingTerminalToggle =
    floatingTerminalEnabled && floatingTerminalTriggerLocation === 'status-bar'
  // Every available provider appears in the Usage popover, even when hidden from the bottom bar.
  const allRosterProviders = sortUsageRosterProviders(availableUsageProviders)
  // Respect per-provider bar visibility and match the Usage popover's order so non-readings clip first.
  const rosterProviders = allRosterProviders.filter((p) =>
    isPluginUsageProviderId(p.provider)
      ? !isPluginUsageProviderHiddenInStatusBar(p.provider, hiddenStatusBarPluginUsageProviders)
      : statusBarItems.includes(p.provider)
  )
  const hasVisibleUsageMeters = rosterProviders.length > 0
  // Why not a closed local bar: starting up on this computer shows no loading state.
  const awaitsReadings = remoteOwned || usageMachine.pickedHostId !== null || usageMenuOpen
  // Shown meters whose machine has not answered; hidden ones never count as loading.
  const pendingUsageProviders = awaitsReadings
    ? (ownerUsage.pendingProviders ?? []).filter((provider) => statusBarItems.includes(provider))
    : []
  const isPendingUsageProvider = (p: ProviderRateLimits): boolean =>
    pendingUsageProviders.some((id) => id === p.provider)
  const answeredUsageProviders = rosterProviders.filter((p) => !isPendingUsageProvider(p))
  const allAnsweredUsageProviders = allRosterProviders.filter((p) => !isPendingUsageProvider(p))
  // Why not every pending agent: a machine also reads agents it lacks, whose rows would only vanish.
  const expectedUsageProviders = pendingUsageProviders.filter(
    (id) =>
      rosterProviders.some((p) => p.provider === id) ||
      ((id === 'claude' || id === 'codex') && isStatusBarItemAvailable(id, detectedAgentIds))
  )
  const usageLoading = pendingUsageProviders.length > 0
  const hasPluginUsageProviders = pluginUsageProviders.length > 0
  const usageSurface = usageAreaSurface({
    pickedMachine: usageMachine.pickedHostId,
    empty: !hasPluginUsageProviders && isUsageEmptyState(rateLimits, usageSettings),
    hasMeters: hasVisibleUsageMeters || allRosterProviders.length > 0,
    menuOpen: usageMenuOpen,
    loading: usageLoading
  })
  const anyVisible = hasVisibleUsageMeters || showResourceUsage || usageMenuOpen || usageLoading
  const showEmptyUsageCta = usageSurface === 'empty' && !usageEmptyStateDismissed
  const anyFetching =
    isAnyUsageProviderFetching(rateLimits) ||
    pluginUsageProviders.some((entry) => entry.rateLimits.status === 'fetching')

  const floatingTerminalActionLabel = floatingTerminalOpen
    ? t('auto.components.status.bar.floatingWorkspace.minimize', 'Minimize Floating Workspace')
    : t('auto.components.status.bar.floatingWorkspace.show', 'Show Floating Workspace')
  const showFloatingWorkspaceAttentionDot = !floatingTerminalOpen && hasFloatingUnread

  const isProviderRefreshing = (provider: ProviderRateLimits['provider']): boolean =>
    isProviderRefreshInFlight(
      provider,
      rosterProviders.find((entry) => entry.provider === provider)?.status
    )
  const handleRefresh = async (): Promise<void> => {
    if (isRefreshing || !hostScope) {
      return
    }
    const displayedAccounts = (['claude', 'codex'] as const).filter((provider) =>
      allRosterProviders.some((entry) => entry.provider === provider)
    )
    setIsRefreshing(true)
    await runWithFinally(
      () =>
        Promise.all([
          (refreshRemote ?? refreshRateLimits)(displayedAccounts),
          refreshDetectedAgents(undefined, { wakeWslDistro: true, userInitiated: true }),
          ...refreshAllPluginUsageProviders(pluginUsageProviders)
        ]),
      () => {
        if (mountedRef.current) {
          setIsRefreshing(false)
        }
      }
    )
  }
  const handleUsageDetails = (): void => {
    if (!hostScope) {
      return
    }
    setUsageMenuOpen(false)
    openSettingsTarget({ pane: 'stats', repoId: null, hostScope })
    openSettingsPage()
  }
  const handleOpenProviderAccounts = (provider: ProviderRateLimits['provider'] | null): void => {
    if (!hostScope) {
      return
    }
    const sectionId = provider ? getUsageProviderAccountsSectionId(provider) : null
    // Why: a placeholder for a CLI-owned provider still leads to the host's accounts.
    if (provider && !sectionId && !remoteOwner) {
      return
    }
    setUsageMenuOpen(false)
    openSettingsTarget({
      pane: 'accounts',
      repoId: null,
      hostScope,
      ...(sectionId ? { sectionId } : {})
    })
    openSettingsPage()
  }
  const canSignInFromUsageRow = (provider: ProviderRateLimits['provider']): boolean =>
    hostScope !== null && usageRowSignInOpensSettings(provider, settings)
  const handleUsageMenuOpenChange = (nextOpen: boolean): void => {
    if (nextOpen) {
      usageMenuFocusHandoff.reset()
      recordFeatureInteraction('usage-tracking')
    }
    setUsageMenuOpen(nextOpen)
  }

  return {
    answeredUsageProviders,
    allAnsweredUsageProviders,
    allRosterProviders,
    anyFetching,
    anyVisible,
    availableUsageProviders,
    canSignInFromUsageRow,
    detectedAgentIds,
    expectedUsageProviders,
    hiddenStatusBarPluginUsageProviders,
    floatingTerminalActionLabel,
    floatingTerminalShortcut,
    handleManageAccounts: () => handleOpenProviderAccounts(null),
    handleOpenProviderAccounts,
    handleRefresh,
    handleRefreshProvider,
    handleUsageDetails,
    handleUsageMenuOpenChange,
    hasVisibleUsageMeters,
    isEmptyUsageState: !hasPluginUsageProviders && usageSurface === 'empty',
    isProviderRefreshing,
    isRefreshing,
    menuOpen,
    menuPoint,
    ownerUsage,
    pendingUsageProviders,
    petEnabled,
    pluginUsageProviders,
    recordFeatureInteraction,
    remoteOwner,
    rosterProviders,
    setMenuOpen,
    setMenuPoint,
    showEmptyUsageCta,
    showFloatingTerminalToggle,
    showFloatingWorkspaceAttentionDot,
    showGitBlame,
    showPorts,
    showResourceUsage,
    showSsh,
    statusBarItems,
    statusBarUsageMode,
    toggleStatusBarItem,
    toggleStatusBarPluginUsageProvider: appStoreActions.toggleStatusBarPluginUsageProvider,
    usageLoading,
    usageMachine,
    usageSurface,
    usageMenuFocusHandoff,
    usageMenuOpen,
    usagePercentageDisplay
  }
}

export type StatusBarController = NonNullable<ReturnType<typeof useStatusBarController>>
