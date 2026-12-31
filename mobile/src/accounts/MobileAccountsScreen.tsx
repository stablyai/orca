import { useEffect, useState, useCallback } from 'react'
import { View, ScrollView } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useFocusEffect, useLocalSearchParams } from 'expo-router'
import { ChevronLeft, RefreshCw } from 'lucide-react-native'
import { loadHosts, peekHosts } from '../host-catalog/host-store'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { useHostConnectionInputs } from '../transport/connection/client-context-connection-metrics'
import { classifyConnection, isConnectionOutage } from '../transport/connection/connection-health'
import {
  HostOfflineBanner,
  useHostOfflineBanner
} from '../components/host-connection/HostOfflineBanner'
import { RefreshControl } from '../components/list/RefreshControl'
import { useAskedRefresh } from '../components/list/use-asked-refresh'
import { useRefreshHint } from '../query/refresh-hint'
import { MobileAccountsLoadState } from './MobileAccountsLoadState'
import { spacing } from '../theme/mobile-theme'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { stylesSheet } from './mobile-accounts-screen-styles'
import { useNow } from '../hooks/use-now'
import { ClaudeIcon, OpenAIIcon } from '../components/icons/AgentIcons'
import {
  type ProviderKey,
  getAccountUsageReadings,
  getActiveProviderRateLimits,
  getInactiveProviderUsage,
  getSystemDefaultProviderUsage,
  hasActiveProviderUsage
} from './usage/usage-selectors'
import { getProviderDisplayName } from '../../../src/shared/agent-usage/display/usage-provider-windows'
import { EarlierUsageContext, ProviderUsageWindows } from './ProviderUsageWindows'
import {
  getActiveCodexAccountIdForRateLimitTarget,
  getCodexResetCreditSummary
} from './usage/codex-reset-credit'
import { CodexResetCreditAction } from './usage/CodexResetCreditAction'
import { UsageStatusNote } from './usage/UsageStatusNote'
import { useCodexResetCreditAction } from './usage/use-codex-reset-credit-action'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { TransientToast, useTransientToast } from '../components/feedback/TransientToast'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton, NavBarButtonOnSheetContext } from '../components/nav-bar/NavBarButton'
import { ListGroup, SectionHeader, ListRow } from '../components/list/ListGroup'
import { useRouteHandoff } from '../navigation/route-handoff'
import { accountPlace, accountPlaceNames, systemDefaultPlace } from './account-place'
import { useMobileAccountsSnapshot } from './use-mobile-accounts-snapshot'
import { antigravityBusyId } from './antigravity-account-section'
import { ProviderAccountSections } from './provider-account-sections'
import { cliLoginLabel } from '../../../src/shared/agent-accounts/cli-login-label'
import {
  getManagedAccountInlineLabel,
  getManagedAccountPrimaryLabel
} from '../../../src/shared/agent-accounts/managed-account-display-names'
import {
  getCodexAccountDisplayDetail,
  getCodexAccountDisplayLabel
} from '../../../src/shared/agent-accounts/codex-account-display-label'
import { useThemedStyles } from '../theme/themed-styles'
import { ManageOnDesktopHint, useAccountsScreenSignIn } from './sign-in/use-accounts-screen-sign-in'
import { useAccountManageSheet } from './manage/use-account-manage-sheet'
import { useSelectProviderAccount } from './use-select-provider-account'
import { AccountManageFooter } from './manage/AccountManageFooter'
import { LoadedContent } from '../components/motion/LoadedContent'

type AccountsNotice = { title: string; message: string }

// Use page ConfirmModal because RN Web Alert.alert is a no-op; Back must hand off to shell’s native stack.
export function MobileAccountsScreen() {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const insets = useSafeAreaInsets()
  const { hostId } = useLocalSearchParams<{ hostId: string }>()

  // Why: shared client per host.
  const { client, state: connState } = useHostClient(hostId)
  const connectionInputs = useHostConnectionInputs(hostId)
  // Seed from the last host read so the subtitle is there on the first frame.
  const [hostName, setHostName] = useState(
    () => peekHosts()?.find((host) => host.id === hostId)?.name ?? ''
  )
  const [hostError, setHostError] = useState<string | null>(null)
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null)
  // The computer took the switch, and the accounts are being read again.
  const [switched, setSwitched] = useState(false)
  const [clockEnabled, setClockEnabled] = useState(false)
  const [notice, setNotice] = useState<AccountsNotice | null>(null)
  const { message: toastMessage, showToast } = useTransientToast()

  const accounts = useMobileAccountsSnapshot({
    hostId,
    client,
    connState,
    lastConnectedAt: connectionInputs.lastConnectedAt
  })
  const { snapshot, live, acceptSnapshot } = accounts
  const [providerAccountsReload, setProviderAccountsReload] = useState(0)
  const refresh = useCallback(async () => {
    setProviderAccountsReload((value) => value + 1)
    await accounts.refresh()
  }, [accounts.refresh])
  const showSwitched = useCallback(async () => {
    setSwitched(true)
    await refresh()
    setSwitched(false)
  }, [refresh])
  const [pulling, pull] = useAskedRefresh(refresh)
  const [asked, ask] = useAskedRefresh(refresh)
  const error = accounts.error ?? hostError
  // Stored accounts stay up while connecting or offline; re-pair and a failed read on a live connection say so instead.
  const showsAccounts =
    snapshot !== null &&
    (live || (connState !== 'auth-failed' && !(connState === 'connected' && error)))
  const offlineBanner = useHostOfflineBanner({
    client,
    connState,
    lastConnectedAt: connectionInputs.lastConnectedAt,
    outage: isConnectionOutage(classifyConnection({ state: connState, ...connectionInputs }, t)),
    hasData: showsAccounts,
    asOf: accounts.readAt,
    live: true
  })
  const earlier = !live && offlineBanner !== null
  // Accounts are added and signed in again on the computer, whose login the phone relays.
  const signIn = useAccountsScreenSignIn({
    client,
    connected: connState === 'connected',
    hostName,
    bottomInset: insets.bottom,
    live,
    earlier,
    onSignedIn: () => void refresh()
  })
  // Rename, sign in again, reorder and remove a saved account; automatic switching stays desktop-only.
  const manage = useAccountManageSheet({
    client,
    connected: connState === 'connected',
    live,
    canSignIn: signIn.supported && live,
    orderWritable: accounts.orderState?.orderWritable === true,
    orderedIds: (provider) => accounts.orderedAccounts[provider].map((account) => account.id),
    onSignIn: (provider, accountId) => signIn.start({ provider, accountId }),
    // A manage action keeps the tick where it is, unlike a tapped switch.
    onBusyAccountId: (id) => setBusyAccountId(id === null ? null : `manage:${id}`),
    onChanged: refresh,
    onNotice: setNotice,
    onToast: showToast
  })
  // A slow switch, except where the row itself spins.
  const switching =
    busyAccountId !== null && !switched && !busyAccountId.startsWith(antigravityBusyId(''))
  // Stored accounts wait on the stream's first answer for their usage.
  const showRefreshLine = useRefreshHint(
    showsAccounts && offlineBanner === null && (!live || switching)
  )
  const {
    supported: codexResetSupported,
    resetting: resettingCodex,
    resetScope,
    scopeLabel: resetScopeLabel,
    confirmReset: confirmCodexReset,
    confirmation: codexResetConfirmation,
    acceptReset: acceptCodexReset,
    cancelReset: cancelCodexReset
  } = useCodexResetCreditAction({
    client,
    connected: connState === 'connected',
    snapshot,
    accountMutationBusy: busyAccountId !== null,
    onSnapshot: acceptSnapshot,
    onNotice: setNotice
  })

  useFocusEffect(
    useCallback(() => {
      setClockEnabled(true)
      return () => setClockEnabled(false)
    }, [])
  )
  // Why: snapshot pushes only arrive when the desktop's rate-limit poll completes.
  const now = useNow(60_000, clockEnabled)

  useEffect(() => {
    if (!hostId) {
      return
    }
    let stale = false
    void loadHosts().then((hosts) => {
      if (stale) {
        return
      }
      const host = hosts.find((h) => h.id === hostId)
      if (!host) {
        setHostError(t('accounts.screen.hostNotFound', 'Host not found'))
        return
      }
      setHostName(host.name)
    })
    return () => {
      stale = true
    }
  }, [hostId, t])

  const selectAccount = useSelectProviderAccount({
    client,
    snapshot,
    refresh: showSwitched,
    onBusyAccountId: setBusyAccountId,
    onNotice: setNotice
  })

  const renderProviderSection = (provider: ProviderKey) => {
    if (!snapshot) {
      return null
    }
    const state = provider === 'claude' ? snapshot.claude : snapshot.codex
    const activeAccountId =
      provider === 'codex' && snapshot.codex.activeAccountIdsByRuntime
        ? getActiveCodexAccountIdForRateLimitTarget(snapshot)
        : state.activeAccountId
    // The tapped account takes the tick at once, and gives it back if the switch fails.
    const tickedId =
      busyAccountId === `${provider}:default`
        ? null
        : (state.accounts.find((account) => account.id === busyAccountId)?.id ?? activeAccountId)
    const activeUsage = getActiveProviderRateLimits(snapshot, provider)
    const readingFor = getAccountUsageReadings(snapshot, provider)
    const sysUsage = getSystemDefaultProviderUsage(snapshot, provider, activeAccountId, readingFor)
    const activeAcct = state.accounts.find((a) => a.id === activeAccountId) ?? null
    const sel = activeAcct ? readingFor(activeAcct) : sysUsage.limits
    const resetCredit = provider === 'codex' ? getCodexResetCreditSummary(sel, now, t) : null
    const Icon = provider === 'claude' ? ClaudeIcon : OpenAIIcon
    const placeName = accountPlaceNames(state.accounts)
    const defaultPlace = systemDefaultPlace(snapshot, provider)
    // Without a named place, a null account doesn't prove the host uses System default.
    const defaultInUse =
      activeAccountId === null && (defaultPlace?.runtime === 'host' || !!defaultPlace?.wslDistro)
    // Stored rows may name a selection or Codex target the desktop has since changed.
    const switchBlocked = busyAccountId !== null || resettingCodex || !live
    const manageBlocked = busyAccountId !== null || resettingCodex
    const paused = new Set(accounts.orderState?.paused[provider] ?? [])
    return (
      <View>
        <SectionHeader
          title={getProviderDisplayName(provider)}
          icon={<Icon size={14} />}
          first={provider === 'claude'}
        />
        <ListGroup>
          {/* A blocked row drops its press instead of dimming, so the picked one keeps full contrast. */}
          <ListRow
            key="default"
            title={cliLoginLabel(provider, t)}
            subtitle={[
              t('accounts.screen.agentLogin', "Use the agent's own login"),
              defaultPlace && placeName(defaultPlace)
            ]
              .filter(Boolean)
              .join(' · ')}
            detail={
              hasActiveProviderUsage(sysUsage.limits) ? (
                <ProviderUsageWindows
                  limits={sysUsage.limits}
                  now={now}
                  isFetching={sysUsage.isFetching}
                  showEmptyWindows
                />
              ) : undefined
            }
            selected={tickedId === null}
            onPress={
              switchBlocked
                ? undefined
                : () => {
                    // The picked row keeps its press so screen readers still hear it as selected.
                    if (!defaultInUse) {
                      void selectAccount(provider, null)
                    }
                  }
            }
          />
          {accounts.orderedAccounts[provider].map((account) => {
            const isActive = activeAccountId === account.id
            const inactiveEntry = !isActive
              ? getInactiveProviderUsage(snapshot, provider, account.id)
              : null
            const usage = readingFor(account)
            const isFetching =
              (isActive && activeUsage?.status === 'fetching') ||
              (!isActive && inactiveEntry?.isFetching === true)
            const title = getManagedAccountPrimaryLabel(account)
            // Codex logins can share an email across workspaces; desktop tells them apart the same way.
            const place = placeName(accountPlace(account))
            const detail = [
              provider === 'codex' ? getCodexAccountDisplayDetail(account, state.accounts) : null,
              place
            ]
              .filter(Boolean)
              .join(' · ')
            const row = signIn.rowFor(provider, account, activeAccountId, snapshot)
            const signedOutRow = {
              ...row,
              label: (...[name, ...rest]: Parameters<typeof row.label>) =>
                row.label(place ? `${name}, ${place}` : name, ...rest)
            }
            const { signedOut, offerSignIn } = signedOutRow
            return (
              <ListRow
                key={account.id}
                title={title}
                titleEllipsis="email"
                subtitle={
                  [
                    title === account.email ? null : account.email,
                    detail,
                    signedOutRow.note,
                    paused.has(account.id) ? t('accounts.manage.paused', 'Paused') : null
                  ]
                    .filter(Boolean)
                    .join(' · ') || undefined
                }
                {...signedOutRow.props}
                accessibilityLabel={signedOutRow.label(
                  provider === 'codex'
                    ? getCodexAccountDisplayLabel(account, state.accounts)
                    : getManagedAccountInlineLabel(account),
                  paused.has(account.id) ? t('accounts.manage.paused', 'Paused') : null
                )}
                // A signed-out account has no usage to show until it signs in again.
                detail={
                  signedOut ? undefined : (
                    <>
                      <ProviderUsageWindows
                        limits={usage}
                        now={now}
                        isFetching={isFetching}
                        showEmptyWindows
                      />
                      {usage ? <UsageStatusNote limits={usage} /> : null}
                    </>
                  )
                }
                selected={tickedId === account.id}
                onPress={
                  offerSignIn && live
                    ? () => signIn.start({ provider, accountId: account.id })
                    : switchBlocked || isActive || signedOut
                      ? undefined
                      : () => void selectAccount(provider, account.id)
                }
                {...manage.rowProps({ provider, account }, manageBlocked)}
              />
            )
          })}
          {signIn.addRow(provider, state.accounts)}
          {resetCredit && codexResetSupported && resetScope ? (
            <CodexResetCreditAction
              key="codex-reset"
              summary={resetCredit}
              scopeLabel={resetScopeLabel}
              busy={resettingCodex}
              disabled={resettingCodex || busyAccountId !== null || earlier}
              onPress={() => live && confirmCodexReset()}
            />
          ) : null}
        </ListGroup>
      </View>
    )
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      {/* The bar takes the grouped page's grey, so its buttons need the fill that reads on it. */}
      <NavBarButtonOnSheetContext.Provider value>
        <NavBar
          style={styles.bar}
          leading={
            <NavBarButton
              icon={ChevronLeft}
              onPress={() => router.back()}
              accessibilityLabel={t('common.back', 'Back')}
            />
          }
          title={t('accounts.screen.title', 'Accounts')}
          subtitle={hostName || undefined}
          refreshing={(showRefreshLine && !pulling) || asked}
          trailing={
            <NavBarButton
              icon={RefreshCw}
              onPress={ask}
              disabled={!client || asked || pulling || connState !== 'connected'}
              accessibilityLabel={t('accounts.screen.refreshAccounts', 'Refresh accounts')}
            />
          }
        />
      </NavBarButtonOnSheetContext.Provider>

      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          !showsAccounts && { flexGrow: 1 },
          { paddingBottom: insets.bottom + spacing.xl }
        ]}
        refreshControl={
          <RefreshControl
            refreshing={pulling}
            onRefresh={pull}
            enabled={showsAccounts && connState === 'connected' && !asked}
          />
        }
      >
        {!showsAccounts ? (
          <MobileAccountsLoadState
            connState={connState}
            hostName={hostName}
            error={error}
            isReading={accounts.isReading}
            onRetry={() => void refresh()}
          />
        ) : (
          <LoadedContent>
            <EarlierUsageContext value={earlier}>
              <HostOfflineBanner hostName={hostName} state={offlineBanner} />
              {renderProviderSection('claude')}
              {renderProviderSection('codex')}
              <AccountManageFooter
                hint={manage.available}
                automaticSwitching={accounts.orderState?.automaticSwitching ?? null}
              />
              <ProviderAccountSections
                client={client}
                live={live}
                snapshot={snapshot}
                now={now}
                reloadKey={providerAccountsReload}
                busyAccountId={busyAccountId}
                switchBlocked={busyAccountId !== null || resettingCodex || !live}
                onBusyAccountId={setBusyAccountId}
                onSwitched={showSwitched}
                onNotice={setNotice}
                onToast={showToast}
              />
              {signIn.supported ? null : <ManageOnDesktopHint />}
            </EarlierUsageContext>
          </LoadedContent>
        )}
      </ScrollView>
      {signIn.overlay}
      {manage.overlay}
      <ConfirmModal
        visible={codexResetConfirmation !== null}
        title={codexResetConfirmation?.title ?? ''}
        message={codexResetConfirmation?.message}
        confirmLabel={t('accounts.screen.useReset', 'Use reset')}
        onConfirm={acceptCodexReset}
        onCancel={cancelCodexReset}
      />
      <TransientToast message={toastMessage} bottomInset={insets.bottom} />
      <ConfirmModal
        visible={notice !== null}
        title={notice?.title ?? ''}
        message={notice?.message}
        confirmLabel={t('common.ok', 'OK')}
        cancelLabel={null}
        onCancel={() => setNotice(null)}
      />
    </SafeAreaView>
  )
}
