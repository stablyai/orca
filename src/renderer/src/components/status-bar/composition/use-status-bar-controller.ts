import { runWithFinally } from '@/lib/run-with-finally'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/overlay-interaction/close-all-context-menus'
import { useEffect, useRef, useState } from 'react'
import { useFloatingWorkspaceShortcutLabel } from '@/lib/keyboard/with-shortcut-hint'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFloatingWorkspaceHasUnread } from '../../../store/workspaces/floating/floating-workspace-unread-selector'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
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
  // Why: pet segment is driven purely by experimentalPet, not statusBarItems, to avoid double-toggling the surface (see design doc).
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
  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const closeMenu = (): void => setMenuOpen(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
    return () => window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
  }, [menuOpen])

  const hostScope = getUsageOwnerHostScope(remoteOwner)
  const { handleRefreshProvider, isProviderRefreshing: isProviderRefreshInFlight } =
    useProviderUsageRefresh({
      canRefresh: hostScope !== null,
      isAllRefreshing: isRefreshing,
      refreshRemote,
      refreshLocal: refreshProviderUsage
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
  const visibleClaude = getVisibleUsageProvider('claude', rateLimits.claude, usageSettings)
  const visibleCodex = getVisibleUsageProvider('codex', rateLimits.codex, usageSettings)
  const visibleGemini = getVisibleUsageProvider('gemini', rateLimits.gemini, usageSettings)
  const visibleKimi = getVisibleUsageProvider('kimi', rateLimits.kimi, usageSettings)
  const visibleAntigravity = getVisibleUsageProvider(
    'antigravity',
    rateLimits.antigravity,
    usageSettings
  )
  const visibleMiniMax = getVisibleUsageProvider('minimax', rateLimits.minimax, usageSettings)
  const visibleGrok = getVisibleUsageProvider('grok', rateLimits.grok, usageSettings)
  const visibleCursor = getVisibleUsageProvider('cursor', rateLimits.cursor, usageSettings)
  const visibleCopilot = getVisibleUsageProvider('copilot', rateLimits.copilot, usageSettings)
  const visibleZcode = getVisibleUsageProvider('zcode', rateLimits.zcode, usageSettings)
  const visibleMuse = getVisibleUsageProvider('muse', rateLimits.muse, usageSettings)
  const visibleDeepSeek = getVisibleUsageProvider('deepseek', rateLimits.deepseek, usageSettings)
  const visibleCodebuddy = getVisibleUsageProvider('codebuddy', rateLimits.codebuddy, usageSettings)
  const showCliProvider = (
    id: 'claude' | 'codex' | 'gemini' | 'kimi' | 'grok' | 'muse' | 'codebuddy',
    visible: ProviderRateLimits | null
  ): boolean =>
    visible !== null &&
    statusBarItems.includes(id) &&
    isStatusBarItemAvailable(id, detectedAgentIds)
  const showClaude = showCliProvider('claude', visibleClaude)
  const showCodex = showCliProvider('codex', visibleCodex)
  const showGemini = showCliProvider('gemini', visibleGemini)
  const showKimi = showCliProvider('kimi', visibleKimi)
  const showAntigravity =
    visibleAntigravity !== null &&
    statusBarItems.includes('antigravity') &&
    isAntigravityStatusBarItemAvailable(
      detectedAgentIds,
      visibleAntigravity,
      rateLimits.antigravityTarget,
      usageSettings.antigravityConfigured
    )
  // MiniMax supports cookie/API-key usage without an installed CLI.
  const showMiniMax = visibleMiniMax !== null && statusBarItems.includes('minimax')
  const showGrok = showCliProvider('grok', visibleGrok)
  // Cursor IDE sessions can supply usage without cursor-agent on PATH.
  const showCursor = visibleCursor !== null && statusBarItems.includes('cursor')
  const showCopilot = visibleCopilot !== null && statusBarItems.includes('copilot')
  const showZcode =
    visibleZcode !== null &&
    statusBarItems.includes('zcode') &&
    isZcodeStatusBarItemAvailable(detectedAgentIds, rateLimits.zcodePlanApiKeyConfigured)
  const showMuse = showCliProvider('muse', visibleMuse)
  const showCodebuddy = showCliProvider('codebuddy', visibleCodebuddy)
  // DeepSeek balance uses an API key (saved or env) without requiring an installed CLI.
  const showDeepSeek = visibleDeepSeek !== null && statusBarItems.includes('deepseek')
  // OpenCode Go usage can use web credentials independently of CLI detection.
  const visibleOpencodeGo = getVisibleUsageProvider(
    'opencode-go',
    rateLimits.opencodeGo,
    usageSettings
  )
  const showOpencodeGo = visibleOpencodeGo !== null && statusBarItems.includes('opencode-go')
  const showSsh = statusBarItems.includes('ssh')
  const showResourceUsage = statusBarItems.includes('resource-usage')
  const showPorts = statusBarItems.includes('ports')
  const showGitBlame = statusBarItems.includes('git-blame')
  const showFloatingTerminalToggle =
    floatingTerminalEnabled && floatingTerminalTriggerLocation === 'status-bar'
  // Respect per-item visibility and match the Usage popover's order so non-readings clip first.
  const rosterProviders = sortUsageRosterProviders(
    [
      showClaude ? visibleClaude : null,
      showCodex ? visibleCodex : null,
      showGemini ? visibleGemini : null,
      showAntigravity ? visibleAntigravity : null,
      showOpencodeGo ? visibleOpencodeGo : null,
      showKimi ? visibleKimi : null,
      showMiniMax ? visibleMiniMax : null,
      showGrok ? visibleGrok : null,
      showCursor ? visibleCursor : null,
      showCopilot ? visibleCopilot : null,
      showZcode ? visibleZcode : null,
      showMuse ? visibleMuse : null,
      showDeepSeek ? visibleDeepSeek : null,
      showCodebuddy ? visibleCodebuddy : null
    ].filter((p): p is ProviderRateLimits => p !== null)
  )
  const hasVisibleUsageMeters = rosterProviders.length > 0
  const usageSurface = usageAreaSurface({
    pickedMachine: usageMachine.pickedHostId,
    empty: isUsageEmptyState(rateLimits, usageSettings),
    hasMeters: hasVisibleUsageMeters
  })
  const anyVisible = hasVisibleUsageMeters || showResourceUsage
  const showEmptyUsageCta = usageSurface === 'empty' && !usageEmptyStateDismissed
  const anyFetching = isAnyUsageProviderFetching(rateLimits)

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
      provider === 'claude' ? showClaude : showCodex
    )
    setIsRefreshing(true)
    await runWithFinally(
      () =>
        Promise.all([
          (refreshRemote ?? refreshRateLimits)(displayedAccounts),
          refreshDetectedAgents(undefined, { wakeWslDistro: true, userInitiated: true })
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
    anyFetching,
    anyVisible,
    canSignInFromUsageRow,
    detectedAgentIds,
    floatingTerminalActionLabel,
    floatingTerminalShortcut,
    handleManageAccounts: () => handleOpenProviderAccounts(null),
    handleOpenProviderAccounts,
    handleRefresh,
    handleRefreshProvider,
    handleUsageDetails,
    handleUsageMenuOpenChange,
    hasVisibleUsageMeters,
    isEmptyUsageState: usageSurface === 'empty',
    isProviderRefreshing,
    isRefreshing,
    menuOpen,
    menuPoint,
    ownerUsage,
    petEnabled,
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
    usageMachine,
    usageSurface,
    usageMenuFocusHandoff,
    usageMenuOpen,
    usagePercentageDisplay
  }
}

export type StatusBarController = NonNullable<ReturnType<typeof useStatusBarController>>
