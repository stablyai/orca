import { useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from 'react'
import { withManagedAccountDisplayNames } from '#shared/agent-accounts/managed-account-display-names'
import { useObservedAccountUsage } from './use-observed-account-usage'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useScopeServerName } from '../../provider-accounts/use-provider-host-scope'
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
import { SettingsSearchScope } from '../section-layout/settings-section-search-context'
import { AccountDirectory } from './account-directory'
import { matchesSettingsSearch } from '../search/settings-search'
import { providerAccountMatchesView } from '../../provider-accounts/provider-account-visibility'
import { GrokAccountsSection } from './providers/GrokAccountsSection'
import { RemoteCliUsageAccountsSection } from './providers/RemoteCliUsageAccountsSection'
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
import { EMPTY_WSL_DISTROS, getSelectedAccountRuntime } from './scope/accounts-pane-runtime'
import { getRuntimeSentenceLabel } from '../../../lib/provider-accounts/account-runtime-label'
import { createAccountsPaneRunners, createRetryTarget } from './accounts-pane-account-actions'
import { renderAccountsLocationSection } from './scope/accounts-pane-location-section'
import { isSystemDefaultActive } from './scope/system-default-lanes'
import { renderClaudeAccountsSection } from './claude/accounts-pane-claude-section'
import { useCodexPendingLoginUrl } from './codex/use-codex-pending-login-url'
import { renderCodexAccountsSection } from './codex/accounts-pane-codex-section'
import { renderGeminiAccountsSection } from './providers/accounts-pane-gemini-section'
import { renderOpenCodeAccountsSection } from './providers/accounts-pane-opencode-section'
import { useUsageHostSettings } from './usage/use-usage-host-settings'
import { ManagedDataAccountsSection } from './providers/ManagedDataAccountsSection'
import { renderAccountsRemovalDialogs } from './accounts-pane-removal-dialogs'
import { useAccountsPaneOrder } from './accounts-pane-order'
import { useProviderSummaryUsage } from './use-provider-summary-usage'
import { useAccountsPaneRoster } from './use-accounts-pane-roster'
import { useAccountsPaneUsageActions } from './use-accounts-pane-usage-actions'
import { useAccountsPaneCodexStatus } from './use-accounts-pane-codex-status'
import { CodexResetConfirmation } from '../../status-bar/accounts/CodexResetCredits'
import { useManagedDataAccounts } from './use-managed-data-accounts'
import { useRotatingAccounts } from './use-rotating-accounts'
import { useAutomaticAccountSwitching } from './providers/AutomaticAccountSwitchingSetting'
import { AccountSoftUsageCapDialog, useSoftUsageCapDialogState } from './AccountSoftUsageCapDialog'
import { appStoreActions } from '@/store/actions'
import type { AutomaticAccountSwitchProvider } from '#shared/agent-accounts/automatic-switch-providers'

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
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const codexRateLimits = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.codex)
  const codexRateLimitTarget = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.codexTarget)
  const miniMaxRateLimits = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.minimax)
  const deepSeekRateLimits = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.deepseek)
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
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
  const isCurrentAccountOwner = (): boolean => currentAccountOwnerKeyRef.current === accountOwnerKey
  // Keep real names separate so scope labels cannot interpolate prose fallbacks.
  const remoteServerName = useScopeServerName(accountOwner)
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
  const roster = useAccountsPaneRoster(scopeEnvironmentId)
  const remoteRateLimits =
    scopeEnvironmentId && roster.ownerUsage?.environmentId === scopeEnvironmentId
      ? roster.ownerUsage.rateLimits
      : null
  const usage = useProviderSummaryUsage(accountRuntime, isRemoteAccountScope, remoteRateLimits)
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
  const [renameSession, setRenameSession] = useState<{
    ownerKey: string
    target: RenameAccountTarget
  } | null>(null)
  const [renamingAccountKeys, setRenamingAccountKeys] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const softCapDialog = useSoftUsageCapDialogState(accountOwnerKey)
  const renameTarget = renameSession?.ownerKey === accountOwnerKey ? renameSession.target : null
  const setRenameTarget = (next: SetStateAction<RenameAccountTarget | null>): void =>
    setRenameSession((current) => {
      const active = current?.ownerKey === accountOwnerKey ? current.target : null
      const resolved = typeof next === 'function' ? next(active) : next
      return resolved ? { ownerKey: accountOwnerKey, target: resolved } : null
    })
  const accountVisibilityOptions = {
    remoteOwner: isRemoteAccountScope,
    ownerPlatform: accountOwnerPlatform
  }
  const matchesView = (account: Parameters<typeof providerAccountMatchesView>[0]) =>
    providerAccountMatchesView(account, accountRuntime, accountVisibilityOptions)
  const visibleClaudeAccounts = claudeAccounts.accounts.filter(matchesView)
  const visibleCodexAccounts = codexAccounts.accounts.filter(matchesView)
  const codexStatus = useAccountsPaneCodexStatus({
    codexAccounts,
    accountRuntime,
    isRemoteAccountScope,
    codexRateLimits,
    codexRateLimitTarget,
    codexAccountsLoaded: roster.codexAccountsLoaded
  })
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
  const usageCredentialHostNamed = Boolean(remoteServerName?.trim())
  const usageHostSettings = useUsageHostSettings(
    accountOwner,
    remoteServerLabel,
    usageCredentialHostNamed,
    settings,
    updateSettings
  )

  // One construction site: each runner reads the owner ref only when its action settles.
  const { runCodexAccountAction, runClaudeAccountAction, renameAccount } =
    createAccountsPaneRunners({
      settings,
      accountOwner,
      hostLabel: usageCredentialHostNamed ? remoteServerLabel : null,
      isCurrentAccountOwner,
      accountRuntime,
      isRemoteAccountScope,
      codexAccounts,
      setCodexAccounts: roster.setCodexAccounts,
      setCodexAccountsLoaded: roster.setCodexAccountsLoaded,
      setCodexAction,
      claudeAccounts,
      setClaudeAccounts: (next) => {
        roster.setClaudeAccounts(next)
        roster.setClaudeAccountsLoaded(true)
      },
      setClaudeAction,
      setRenamingAccountKeys,
      fetchSettings: appStoreActions.fetchSettings,
      recordFeatureInteraction
    })
  const [register] = useState(() => createRetryTarget(accountOwnerKey))
  useLayoutEffect(() => {
    currentAccountOwnerKeyRef.current = accountOwnerKey
    return register({ codex: runCodexAccountAction, claude: runClaudeAccountAction }, roster)
  })
  const baseModel: AccountsPaneSectionModel = {
    settings,
    accountOrder: accountOrder && {
      ...accountOrder,
      save: automaticSwitching?.enabled ? accountOrder.save : undefined
    },
    pausedAccounts: automaticSwitching?.pausedAccounts,
    softUsageCaps: automaticSwitching?.softUsageCaps,
    setSoftUsageCapTarget: softCapDialog.setTarget,
    switchingProviders: automaticSwitching?.providers,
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
    accountRuntime,
    accountRuntimeSentenceLabel,
    accountRuntimeUnavailable,
    accountVisibilityOptions,
    claudeAccounts,
    claudeAction,
    visibleClaudeAccounts,
    systemClaudeActive:
      roster.claudeAccountsLoaded &&
      isSystemDefaultActive(
        claudeAccounts,
        visibleClaudeAccounts,
        accountRuntime,
        accountVisibilityOptions
      ),
    setRemoveClaudeTarget,
    renameTarget,
    setRenameTarget,
    renameAccount,
    renamingAccountKeys,
    runClaudeAccountAction,
    codexAccounts,
    codexAction,
    codexLoginUrl: useCodexPendingLoginUrl(!isRemoteAccountScope),
    visibleCodexAccounts,
    systemCodexActive:
      roster.codexAccountsLoaded &&
      isSystemDefaultActive(
        codexAccounts,
        visibleCodexAccounts,
        accountRuntime,
        accountVisibilityOptions
      ),
    ...codexStatus,
    codexAccountsLoaded: roster.codexAccountsLoaded,
    claudeAccountsLoaded: roster.claudeAccountsLoaded,
    rosterFailed: roster.rosterFailed,
    reloadRoster: roster.reloadRoster,
    ...usage.credentials,
    codexRateLimits,
    codexRateLimitTarget,
    claudeAccountUsage,
    serverClaudeReading: remoteRateLimits?.claude,
    codexAccountUsage,
    setRemoveCodexTarget,
    runCodexAccountAction,
    recordOpenCodeSettingEdit
  }
  const { usageActions, resetDialogProps } = useAccountsPaneUsageActions(baseModel, {
    wslHostDistro,
    roster
  })
  const model: AccountsPaneSectionModel = { ...baseModel, usageActions }
  // A provider that is off has no priority or paused accounts to show, as with the main switch off.
  const isOff = (provider: AutomaticAccountSwitchProvider): boolean =>
    automaticSwitching?.providers?.isOff(provider) === true
  const dataAccounts = useManagedDataAccounts(accountOwner)
  const rotates = useRotatingAccounts({
    owner: accountOwner,
    claude: claudeAccounts,
    codex: codexAccounts,
    data: dataAccounts,
    antigravityOff: isOff('antigravity')
  })
  const pausedFor = (provider: AutomaticAccountSwitchProvider) =>
    isOff(provider) ? undefined : model.pausedAccounts
  const modelFor = (provider: 'claude' | 'codex'): AccountsPaneSectionModel =>
    isOff(provider)
      ? {
          ...model,
          pausedAccounts: undefined,
          softUsageCaps: undefined,
          accountOrder: model.accountOrder && { ...model.accountOrder, save: undefined }
        }
      : model
  // A desktop reads Grok/Cursor/Copilot from its own files; the web client gets its server's meter.
  const readsOwnerLocalAccounts = !isRemoteAccountScope || isWebClientLocation()
  const managedDataShown = !searchQuery || /opencode|devin|muse|account/i.test(searchQuery)
  const matches = (entries: ReturnType<typeof getAccountsLocationSearchEntries>): boolean =>
    matchesSettingsSearch(searchQuery, entries)
  const localSection = (
    entries: ReturnType<typeof getAccountsLocationSearchEntries>,
    node: React.JSX.Element
  ): React.JSX.Element | null => (readsOwnerLocalAccounts && matches(entries) ? node : null)
  const location =
    wslSupportedPlatform &&
    !isRemoteAccountScope &&
    !wslHostDistro &&
    matches(getAccountsLocationSearchEntries())
      ? renderAccountsLocationSection(model, t)
      : null
  const providerSections = [
    codexSectionShown ? renderCodexAccountsSection(modelFor('codex'), t, intlLocale) : null,
    claudeSectionShown ? renderClaudeAccountsSection(modelFor('claude'), t, intlLocale) : null,
    matches(getAccountsAntigravitySearchEntries()) ? (
      <SettingsSearchScope
        key={`antigravity:${accountOwnerKey}:${accountRuntime.runtime}:${accountRuntime.wslDistro ?? ''}`}
        entries={getAccountsAntigravitySearchEntries()}
      >
        <AntigravityAccountsSection
          owner={accountOwner}
          accountSwitchingEnabled={accountOrder !== undefined}
          reorderEnabled={automaticSwitching?.enabled === true && !isOff('antigravity')}
          pausedAccounts={pausedFor('antigravity')}
          softUsageCaps={isOff('antigravity') ? undefined : model.softUsageCaps}
          onEditSoftUsageCap={softCapDialog.setTarget}
          target={{ runtime: accountRuntime.runtime, wslDistro: accountRuntime.wslDistro }}
          label={accountRuntimeSentenceLabel}
          renameHostLabel={usageCredentialHostNamed ? remoteServerLabel : null}
          {...usage.antigravity}
          ownerPlatform={accountOwnerPlatform}
        />
      </SettingsSearchScope>
    ) : null,
    // A paired web client can't change its server's setting yet.
    !isWebClientLocation()
      ? localSection(getAccountsGeminiSearchEntries(), renderGeminiAccountsSection(model, t))
      : null,
    matches(getAccountsGrokSearchEntries()) ? (
      readsOwnerLocalAccounts ? (
        <SettingsSearchScope key="grok" entries={getAccountsGrokSearchEntries()}>
          <GrokAccountsSection />
        </SettingsSearchScope>
      ) : scopeEnvironmentId ? (
        <RemoteCliUsageAccountsSection
          key={`grok:${accountOwnerKey}`}
          provider="grok"
          environmentId={scopeEnvironmentId}
          hostLabel={remoteServerLabel ?? ''}
          usage={remoteRateLimits?.grok ?? null}
          authConfigured={remoteRateLimits?.grokAuthConfigured === true}
          loaded={roster.ownerUsage?.environmentId === scopeEnvironmentId}
          onRefreshed={(next) => roster.applyRemoteUsageSnapshot(scopeEnvironmentId, 'grok', next)}
        />
      ) : null
    ) : null,
    managedDataShown ? (
      <ManagedDataAccountsSection
        key="opencode"
        provider="opencode"
        target={accountOwner}
        data={dataAccounts}
        pausedAccounts={pausedFor('opencode')}
      />
    ) : null,
    matches(getAccountsOpencodeSearchEntries()) ? renderOpenCodeAccountsSection(model, t) : null,
    managedDataShown ? (
      <ManagedDataAccountsSection
        key="devin"
        provider="devin"
        target={accountOwner}
        data={dataAccounts}
        pausedAccounts={pausedFor('devin')}
      />
    ) : null,
    managedDataShown ? (
      <ManagedDataAccountsSection
        key="muse"
        provider="muse"
        target={accountOwner}
        data={dataAccounts}
        pausedAccounts={pausedFor('muse')}
      />
    ) : null,
    ...renderAccountsUsageSections({
      searchQuery,
      accountOwnerKey,
      isRemoteAccountScope,
      readsOwnerGrokCursor: readsOwnerLocalAccounts,
      remoteCliUsage:
        !readsOwnerLocalAccounts && scopeEnvironmentId
          ? {
              environmentId: scopeEnvironmentId,
              hostLabel: remoteServerLabel ?? '',
              rateLimits: remoteRateLimits,
              loaded: roster.ownerUsage?.environmentId === scopeEnvironmentId,
              onRefreshed: (provider, next) =>
                roster.applyRemoteUsageSnapshot(scopeEnvironmentId, provider, next)
            }
          : null,
      usageCredentialHost,
      usageCredentialHostNamed,
      usageHostSettings,
      miniMaxRateLimits,
      deepSeekRateLimits: isRemoteAccountScope
        ? (remoteRateLimits?.deepseek ?? null)
        : deepSeekRateLimits,
      recordFeatureInteraction
    })
  ]

  return (
    <div className="space-y-6">
      {renderAccountsRemovalDialogs(model, removeCodexTarget, removeClaudeTarget, t)}
      <AccountSoftUsageCapDialog
        target={softCapDialog.target}
        saveUnavailable={!automaticSwitching?.softUsageCaps}
        onClose={() => softCapDialog.setTarget(null)}
        onSave={async (target, cap) => {
          const saver = automaticSwitching?.softUsageCaps
          if (!saver) {
            throw new Error(
              t(
                'accounts.softCap.unavailableError',
                'Turn on automatic account switching to save soft usage caps.'
              )
            )
          }
          await saver.set(target.provider, target.id, cap)
        }}
      />
      <CodexResetConfirmation {...resetDialogProps} />
      <AccountDirectory
        key={`${accountOwnerKey}:${accountRuntime.runtime}:${accountRuntime.wslDistro ?? ''}`}
        model={model}
        location={location}
        automaticSwitching={automaticSwitching}
        rotates={rotates}
      >
        {providerSections}
      </AccountDirectory>
    </div>
  )
}
