import { useEffect, useMemo, useRef, useState } from 'react'
import { withManagedAccountDisplayNames } from '../../../../../shared/agent-accounts/managed-account-display-names'
import type { CodexConfigSyncStatus } from '../../../../../shared/agent-accounts/codex/codex-config-sync-types'
import { useObservedAccountUsage } from './use-observed-account-usage'
import { useAppStore } from '../../../store/index'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getProviderAccountsOwnerKey } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { getAccountsClaudeSearchEntries } from './accounts-claude-search'
import { getAccountsGeminiSearchEntries } from './accounts-gemini-search'
import {
  getAccountsCodexSearchEntries,
  getAccountsGrokSearchEntries,
  getAccountsAntigravitySearchEntries,
  getAccountsLocationSearchEntries,
  getAccountsOpencodeSearchEntries
} from './accounts-search'
import { getRemoteAccountsPaneScope } from '../../provider-accounts/provider-account-scope'
import { ProviderHostScopeControl } from '../../provider-accounts/ProviderHostScopeControl'
import { SettingsSectionStack } from '../section-layout/SettingsSectionStack'
import { matchesSettingsSearch } from '../search/settings-search'
import { getCodexAccountAuthWarning } from '../../../../../shared/agent-accounts/codex/codex-account-auth-warning'
import { getCodexConfigSyncWarning } from './codex/codex-config-sync-warning'
import {
  getProviderAccountActiveIdForView,
  providerAccountMatchesView
} from '../../provider-accounts/provider-account-visibility'
import { GrokAccountsSection } from './providers/GrokAccountsSection'
import { AntigravityAccountsSection } from './providers/AntigravityAccountsSection'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { renderAccountsUsageSections } from './accounts-pane-usage-sections'
import type {
  AccountsPaneProps,
  AccountsPaneSectionModel,
  ProviderAccountAction,
  RemoveAccountTarget,
  RenameAccountTarget
} from './accounts-pane-types'
import { AccountRenameDialog } from './account-rename-dialog'
import { EMPTY_WSL_DISTROS, getSelectedAccountRuntime } from './scope/accounts-pane-runtime'
import { getRuntimeSentenceLabel } from '../../../lib/provider-accounts/account-runtime-label'
import { watchCodexConfigSyncStatus } from '../../../runtime/provider-accounts/codex-config-sync-observer'
import { createAccountsPaneRunners } from './accounts-pane-account-actions'
import { renderAccountsLocationSection } from './scope/accounts-pane-location-section'
import { isSystemDefaultActive } from './scope/system-default-lanes'
import { renderClaudeAccountsSection } from './claude/accounts-pane-claude-section'
import { renderCodexAccountsSection } from './codex/accounts-pane-codex-section'
import { renderGeminiAccountsSection } from './providers/accounts-pane-gemini-section'
import { renderOpenCodeAccountsSection } from './providers/accounts-pane-opencode-section'
import { useUsageHostSettings } from './usage/use-usage-host-settings'
import { ManagedDataAccountsSection } from './providers/ManagedDataAccountsSection'
import { renderAccountsRemovalDialogs } from './accounts-pane-removal-dialogs'
import { useAccountsPaneOrder } from './accounts-pane-order'
import { useAccountsPaneRoster } from './use-accounts-pane-roster'
import { useAccountsPaneUsageActions } from './use-accounts-pane-usage-actions'
import { CodexResetConfirmation } from '../../status-bar/accounts/CodexResetCredits'
import {
  AutomaticAccountSwitchingSetting,
  useAutomaticAccountSwitching
} from './providers/AutomaticAccountSwitchingSetting'

export function AccountsPane({
  settings,
  updateSettings,
  updateSettingsOrThrow,
  hostScope,
  nativeAccounts = false,
  onAccountLocationChange,
  wslSupportedPlatform = false,
  wslAvailable = false,
  wslDistros = EMPTY_WSL_DISTROS,
  wslCapabilitiesLoading = false,
  accountOwnerPlatform = null,
  wslHostDistro = null
}: AccountsPaneProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const searchQuery = useAppStore((s) => s.settingsSearchQuery)
  const codexRateLimits = useAppStore((s) => s.rateLimits.codex)
  const codexRateLimitTarget = useAppStore((s) => s.rateLimits.codexTarget)
  const miniMaxRateLimits = useAppStore((s) => s.rateLimits.minimax)
  const deepSeekRateLimits = useAppStore((s) => s.rateLimits.deepseek)
  const recordFeatureInteraction = useAppStore((s) => s.recordFeatureInteraction)
  const fetchSettings = useAppStore((s) => s.fetchSettings)
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const recordedOpenCodeSettingEditsRef = useRef<Set<'cookie' | 'workspaceId' | 'apiKey'>>(
    new Set()
  )
  const localAccountRuntime = getSelectedAccountRuntime(
    nativeAccounts ? { ...settings, localAccountRuntime: 'host' } : settings,
    wslSupportedPlatform,
    wslAvailable,
    wslDistros,
    wslCapabilitiesLoading,
    wslHostDistro,
    t
  )
  // Route all account actions to the Settings-selected owner, independent of focused host (#7973).
  const accountOwner = hostScope.target
  const isRemoteAccountScope = accountOwner.kind === 'environment'
  const scopeEnvironmentId = runtimeTargetEnvironmentId(hostScope.target)
  // Late select/remove results belong to their original owner, not the newly shown host.
  const accountOwnerKey = getProviderAccountsOwnerKey(accountOwner)
  const currentAccountOwnerKeyRef = useRef(accountOwnerKey)
  useEffect(() => {
    currentAccountOwnerKeyRef.current = accountOwnerKey
  }, [accountOwnerKey])
  const isCurrentAccountOwner = (): boolean => currentAccountOwnerKeyRef.current === accountOwnerKey
  // Keep real names separate so scope labels cannot interpolate prose fallbacks.
  const remoteServerName = isRemoteAccountScope
    ? (runtimeEnvironments.find((entry) => entry.id === scopeEnvironmentId)?.name ?? null)
    : null
  const remoteServerLabel = isRemoteAccountScope
    ? (remoteServerName ??
      t('auto.components.settings.AccountsPane.remoteServerFallback', 'the remote server'))
    : null
  const accountRuntime = isRemoteAccountScope
    ? { runtime: 'host' as const, label: remoteServerLabel ?? '' }
    : localAccountRuntime
  const accountRuntimeSentenceLabel = isRemoteAccountScope
    ? accountRuntime.label
    : getRuntimeSentenceLabel(accountRuntime)
  const localAccountRuntimeSentenceLabel = getRuntimeSentenceLabel(localAccountRuntime)
  // Reassure desktop users that remote scope did not delete local accounts (#8186); web clients cannot switch back to local accounts.
  const remoteAccountScopeNotice =
    isRemoteAccountScope && !isWebClientLocation() ? (
      <ProviderHostScopeControl
        labelPrefix={t('auto.components.settings.AccountsPane.accountScopePrefix', 'Account scope')}
        scope={getRemoteAccountsPaneScope(remoteServerName, t)}
        className="text-xs"
      />
    ) : null

  const roster = useAccountsPaneRoster(scopeEnvironmentId)
  const remoteRateLimits =
    scopeEnvironmentId && roster.ownerUsage?.environmentId === scopeEnvironmentId
      ? roster.ownerUsage.rateLimits
      : null
  const [codexAction, setCodexAction] = useState<ProviderAccountAction>('idle')
  const [claudeAction, setClaudeAction] = useState<ProviderAccountAction>('idle')
  const accountOrder = useAccountsPaneOrder(
    scopeEnvironmentId,
    settings,
    updateSettingsOrThrow,
    roster.reloadRoster,
    t
  )
  const automaticSwitching = useAutomaticAccountSwitching({
    available: accountOrder !== undefined && !wslHostDistro,
    environmentId: scopeEnvironmentId,
    settings,
    updateSettingsOrThrow
  })
  const claudeSectionShown = matchesSettingsSearch(searchQuery, getAccountsClaudeSearchEntries())
  const codexSectionShown = matchesSettingsSearch(searchQuery, getAccountsCodexSearchEntries())
  const { claudeAccountUsage, codexAccountUsage } = useObservedAccountUsage({
    isRemoteAccountScope,
    ownerUsage: remoteRateLimits,
    localTargetUsage: roster.localTargetUsage,
    claudeShown: claudeSectionShown,
    codexShown: codexSectionShown
  })
  // This desktop's names change with its settings, e.g. a rename in another window.
  const localNames = isRemoteAccountScope ? undefined : settings.managedAccountDisplayNames
  const codexAccounts = useMemo(
    () => withManagedAccountDisplayNames(roster.ownerCodexAccounts, localNames, 'codex'),
    [roster.ownerCodexAccounts, localNames]
  )
  const claudeAccounts = useMemo(
    () => withManagedAccountDisplayNames(roster.ownerClaudeAccounts, localNames, 'claude'),
    [roster.ownerClaudeAccounts, localNames]
  )
  // Capture runtime slots at dialog opening; roster updates could remove the slot needed for restart diffs.
  const [removeCodexTarget, setRemoveCodexTarget] = useState<RemoveAccountTarget | null>(null)
  const [removeClaudeTarget, setRemoveClaudeTarget] = useState<RemoveAccountTarget | null>(null)
  const [renameTarget, setRenameTarget] = useState<RenameAccountTarget | null>(null)
  const [renamingAccountKeys, setRenamingAccountKeys] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const accountVisibilityOptions = {
    remoteOwner: isRemoteAccountScope,
    ownerPlatform: accountOwnerPlatform
  }
  const matchesView = (account: Parameters<typeof providerAccountMatchesView>[0]) =>
    providerAccountMatchesView(account, accountRuntime, accountVisibilityOptions)
  const visibleClaudeAccounts = claudeAccounts.accounts.filter(matchesView)
  const visibleCodexAccounts = codexAccounts.accounts.filter(matchesView)
  const activeCodexAccountId = getProviderAccountActiveIdForView(codexAccounts, accountRuntime)
  // System identity reflects the host’s ~/.codex; per-distro WSL uses generic copy.
  const systemCodexIdentity =
    accountRuntime.runtime === 'host' ? codexAccounts.systemDefault : undefined
  // Desktop rate-limit polls cannot describe remote-owned auth warnings.
  const activeCodexAuthWarning = roster.codexAccountsLoaded
    ? getCodexAccountAuthWarning({
        limits: isRemoteAccountScope ? null : codexRateLimits,
        target: codexRateLimitTarget,
        runtime: accountRuntime,
        activeAccountId: activeCodexAccountId,
        accountId: activeCodexAccountId,
        authKind: activeCodexAccountId === null ? systemCodexIdentity?.authKind : undefined
      })
    : null
  // An unusable ~/.codex leaves the mirror serving stale settings; surface why edits are ignored.
  const [codexConfigSync, setCodexConfigSync] = useState<CodexConfigSyncStatus | null>(null)
  useEffect(() => {
    // Sync status describes local host homes; WSL/remote scopes mirror unrelated homes.
    if (isRemoteAccountScope || accountRuntime.runtime !== 'host') {
      setCodexConfigSync(null)
      return
    }
    // Retry transient managed-home locks serially; lock release changes no effect dependency and overlapping polls could apply stale results.
    return watchCodexConfigSyncStatus(setCodexConfigSync)
    // Selection changes choose a different mirrored home; refetch rather than describe the previous account.
  }, [
    isRemoteAccountScope,
    accountRuntime.runtime,
    activeCodexAccountId,
    roster.codexAccountsLoaded
  ])
  const codexConfigSyncWarning = getCodexConfigSyncWarning(codexConfigSync)
  const systemCodexMissingSignIn = activeCodexAuthWarning === 'missing-sign-in'
  const systemCodexNeedsSignIn = activeCodexAccountId === null && Boolean(activeCodexAuthWarning)
  const accountRuntimeUnavailable =
    accountRuntime.runtime === 'wsl' && !wslAvailable && !wslCapabilitiesLoading

  const recordOpenCodeSettingEdit = (field: 'cookie' | 'workspaceId' | 'apiKey'): void => {
    if (!recordedOpenCodeSettingEditsRef.current.has(field)) {
      recordedOpenCodeSettingEditsRef.current.add(field)
      recordFeatureInteraction('usage-tracking')
    }
  }
  // Usage credentials belong beside the selected host’s poller.
  const usageCredentialHost = { owner: accountOwner, label: remoteServerLabel }
  const usageHostSettings = useUsageHostSettings(
    accountOwner,
    remoteServerLabel,
    settings,
    updateSettings
  )

  // One construction site: each runner reads the owner ref only when its action settles.
  const { runCodexAccountAction, runClaudeAccountAction, renameAccount } =
    createAccountsPaneRunners({
      settings,
      accountOwner,
      hostLabel: accountRuntimeSentenceLabel,
      isCurrentAccountOwner,
      accountRuntime,
      isRemoteAccountScope,
      codexAccounts,
      setCodexAccounts: roster.setCodexAccounts,
      setCodexAccountsLoaded: roster.setCodexAccountsLoaded,
      setCodexAction,
      claudeAccounts,
      setClaudeAccounts: roster.setClaudeAccounts,
      setClaudeAction,
      setRenamingAccountKeys,
      fetchSettings,
      recordFeatureInteraction
    })
  const baseModel: AccountsPaneSectionModel = {
    settings,
    accountOrder: accountOrder && {
      ...accountOrder,
      save: automaticSwitching?.enabled ? accountOrder.save : undefined
    },
    pausedAccounts: automaticSwitching?.pausedAccounts,
    accountOwner,
    updateSettings,
    updateSettingsOrThrow,
    onAccountLocationChange,
    searchQuery,
    recordFeatureInteraction,
    wslSupportedPlatform,
    wslAvailable,
    wslDistros,
    wslCapabilitiesLoading,
    localAccountRuntime,
    localAccountRuntimeSentenceLabel,
    isRemoteAccountScope,
    remoteServerName,
    remoteAccountScopeNotice,
    accountRuntime,
    accountRuntimeSentenceLabel,
    accountRuntimeUnavailable,
    accountVisibilityOptions,
    claudeAccounts,
    claudeAction,
    visibleClaudeAccounts,
    systemClaudeActive: isSystemDefaultActive(
      claudeAccounts,
      visibleClaudeAccounts,
      accountRuntime,
      accountVisibilityOptions
    ),
    setRemoveClaudeTarget,
    setRenameTarget,
    renameAccount,
    renamingAccountKeys,
    runClaudeAccountAction,
    codexAccounts,
    codexAction,
    visibleCodexAccounts,
    systemCodexActive: isSystemDefaultActive(
      codexAccounts,
      visibleCodexAccounts,
      accountRuntime,
      accountVisibilityOptions
    ),
    systemCodexNeedsSignIn,
    systemCodexMissingSignIn,
    systemCodexIdentity,
    activeCodexAuthWarning,
    activeCodexAccountId,
    codexConfigSync,
    codexConfigSyncWarning,
    codexRateLimits,
    codexRateLimitTarget,
    claudeAccountUsage,
    codexAccountUsage,
    setRemoveCodexTarget,
    runCodexAccountAction,
    recordOpenCodeSettingEdit
  }
  const { usageActions, codexResetDialogProps } = useAccountsPaneUsageActions(baseModel, {
    wslHostDistro,
    codexSectionShown,
    roster
  })
  const model: AccountsPaneSectionModel = { ...baseModel, usageActions }
  // A desktop reads Grok/Cursor/Copilot from its own files; the web client gets its server's meter.
  const readsOwnerLocalAccounts = !isRemoteAccountScope || isWebClientLocation()
  const managedDataShown = !searchQuery || /opencode|devin|account/i.test(searchQuery)
  const matches = (entries: ReturnType<typeof getAccountsLocationSearchEntries>): boolean =>
    matchesSettingsSearch(searchQuery, entries)
  const localSection = (
    entries: ReturnType<typeof getAccountsLocationSearchEntries>,
    node: React.JSX.Element
  ): React.JSX.Element | null => (readsOwnerLocalAccounts && matches(entries) ? node : null)
  const automaticSwitchLabel = t('accounts.automaticSwitch.title', 'Switch accounts automatically')
  const devinKey = `devin:${accountOwnerKey}`
  const visibleSections = [
    automaticSwitching && matchesSettingsSearch(searchQuery, { title: automaticSwitchLabel }) ? (
      <AutomaticAccountSwitchingSetting
        key={`automatic-switch:${accountOwnerKey}`}
        label={automaticSwitchLabel}
        switching={automaticSwitching}
      />
    ) : null,
    wslSupportedPlatform &&
    !isRemoteAccountScope &&
    !wslHostDistro &&
    matches(getAccountsLocationSearchEntries())
      ? renderAccountsLocationSection(model, t)
      : null,
    claudeSectionShown ? renderClaudeAccountsSection(model, t, intlLocale) : null,
    codexSectionShown ? renderCodexAccountsSection(model, t, intlLocale) : null,
    matches(getAccountsAntigravitySearchEntries()) ? (
      <AntigravityAccountsSection
        key={`antigravity:${accountOwnerKey}:${accountRuntime.runtime}:${accountRuntime.wslDistro ?? ''}`}
        owner={accountOwner}
        accountSwitchingEnabled={accountOrder !== undefined}
        reorderEnabled={automaticSwitching?.enabled === true}
        pausedAccounts={automaticSwitching?.pausedAccounts}
        target={{ runtime: accountRuntime.runtime, wslDistro: accountRuntime.wslDistro }}
        label={accountRuntimeSentenceLabel}
        ownerPlatform={accountOwnerPlatform}
      />
    ) : null,
    // A paired web client can't change its server's setting yet.
    !isWebClientLocation()
      ? localSection(getAccountsGeminiSearchEntries(), renderGeminiAccountsSection(model, t))
      : null,
    localSection(getAccountsGrokSearchEntries(), <GrokAccountsSection key="grok" />),
    managedDataShown ? (
      <ManagedDataAccountsSection key={accountOwnerKey} provider="opencode" target={accountOwner} />
    ) : null,
    matches(getAccountsOpencodeSearchEntries()) ? renderOpenCodeAccountsSection(model, t) : null,
    managedDataShown ? (
      <ManagedDataAccountsSection key={devinKey} provider="devin" target={accountOwner} />
    ) : null,
    ...renderAccountsUsageSections({
      searchQuery,
      accountOwnerKey,
      isRemoteAccountScope,
      readsOwnerGrokCursor: readsOwnerLocalAccounts,
      usageCredentialHost,
      usageCredentialHostNamed: Boolean(remoteServerName?.trim()),
      usageHostSettings,
      miniMaxRateLimits,
      deepSeekRateLimits: isRemoteAccountScope
        ? (remoteRateLimits?.deepseek ?? null)
        : deepSeekRateLimits,
      recordFeatureInteraction
    })
  ]

  return (
    <div className="space-y-8">
      {renderAccountsRemovalDialogs(model, removeCodexTarget, removeClaudeTarget, t)}
      <CodexResetConfirmation {...codexResetDialogProps} />
      <AccountRenameDialog
        target={
          renameTarget
            ? {
                key: `${renameTarget.provider}:${renameTarget.id}`,
                fallbackLabel: renameTarget.email,
                displayName: renameTarget.displayName
              }
            : null
        }
        onClose={() => setRenameTarget(null)}
        onSave={(displayName) => {
          if (renameTarget) {
            void model.renameAccount(renameTarget, displayName)
          }
        }}
      />
      <SettingsSectionStack sections={visibleSections} />
    </div>
  )
}
