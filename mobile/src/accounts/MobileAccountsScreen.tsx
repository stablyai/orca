import { useEffect, useState, useCallback } from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useFocusEffect, useLocalSearchParams } from 'expo-router'
import { ChevronLeft, RefreshCw } from 'lucide-react-native'
import { loadHosts, peekHosts } from '../host-catalog/host-store'
import { useForceReconnect, useHostClient } from '../transport/connection/host-client-hooks'
import { useHostConnectionInputs } from '../transport/connection/client-context-connection-metrics'
import { classifyConnection, isConnectionOutage } from '../transport/connection/connection-health'
import {
  HostOfflineBanner,
  useHostOfflineBanner
} from '../components/host-connection/HostOfflineBanner'
import { useRefreshHint } from '../query/refresh-hint'
import { MobileAccountsLoadState } from './MobileAccountsLoadState'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useNow } from '../hooks/use-now'
import {
  type ProviderKey,
  getAccountUsageReadings,
  getActiveProviderRateLimits,
  getInactiveProviderUsage,
  getSystemDefaultProviderUsage,
  hasActiveProviderUsage
} from './usage/usage-selectors'
import { getProviderDisplayName } from '../../../src/shared/agent-usage/display/usage-provider-windows'
import { ProviderUsageWindows } from './ProviderUsageWindows'
import {
  getActiveCodexAccountIdForRateLimitTarget,
  getCodexResetCreditSummary
} from './usage/codex-reset-credit'
import { CodexResetCreditAction } from './usage/CodexResetCreditAction'
import { UsageStatusNote } from './usage/UsageStatusNote'
import { useCodexResetCreditAction } from './usage/use-codex-reset-credit-action'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { NavBar } from '../components/nav-bar/NavBar'
import { Dialog } from '../ui/components/Dialog'
import { IconButton } from '../ui/components/IconButton'
import { ClaudeIcon, OpenAIIcon } from '../components/icons/AgentIcons'
import { Spinner } from '../ui/components/Progress'
import { Toast, useToast } from '../ui/components/Toast'
import { ScrollView, View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'
import { AccountRow } from './account-row'
import { AccountsSection } from './accounts-section'
import { useRouteHandoff } from '../navigation/route-handoff'
import { useMobileAccountsSnapshot } from './use-mobile-accounts-snapshot'
import { ProviderAccountSections } from './provider-account-sections'
import {
  getManagedAccountInlineLabel,
  getManagedAccountPrimaryLabel
} from '../../../src/shared/agent-accounts/managed-account-display-names'
import {
  getCodexAccountDisplayDetail,
  getCodexAccountDisplayLabel
} from '../../../src/shared/agent-accounts/codex-account-display-label'
import { ManageOnDesktopHint, useAccountsScreenSignIn } from './sign-in/use-accounts-screen-sign-in'
import { triggerError } from '../platform/haptics/haptics'

type AccountsNotice = { title: string; message: string }

// Use page dialogs because RN Web Alert.alert is a no-op; Back must hand off to shell’s native stack.
export function MobileAccountsScreen() {
  const uiColors = useUiColors()
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const insets = useSafeAreaInsets()
  const { hostId } = useLocalSearchParams<{ hostId: string }>()

  // Why: shared client per host. See docs/mobile-shared-client-per-host.md.
  const { client, state: connState } = useHostClient(hostId)
  const forceReconnect = useForceReconnect()
  const connectionInputs = useHostConnectionInputs(hostId)
  // Seed from the last host read so the subtitle is there on the first frame.
  const [hostName, setHostName] = useState(
    () => peekHosts()?.find((host) => host.id === hostId)?.name ?? ''
  )
  const [hostError, setHostError] = useState<string | null>(null)
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null)
  const [clockEnabled, setClockEnabled] = useState(false)
  const [notice, setNotice] = useState<AccountsNotice | null>(null)
  const { toast, showToast, dismiss: dismissToast } = useToast()

  const accounts = useMobileAccountsSnapshot({
    hostId,
    client,
    connState,
    lastConnectedAt: connectionInputs.lastConnectedAt
  })
  const { snapshot, live, refreshing, acceptSnapshot } = accounts
  const [providerAccountsReload, setProviderAccountsReload] = useState(0)
  const refresh = useCallback(async () => {
    setProviderAccountsReload((value) => value + 1)
    await accounts.refresh()
  }, [accounts.refresh])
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
    forceReconnect: hostId && forceReconnect ? () => void forceReconnect(hostId) : null,
    hasData: showsAccounts,
    asOf: accounts.readAt
  })
  // Accounts are added and signed in again on the computer, whose login the phone relays.
  const signIn = useAccountsScreenSignIn({
    client,
    connected: connState === 'connected',
    hostName,
    bottomInset: insets.bottom,
    live,
    onSignedIn: () => void refresh()
  })
  // Stored accounts wait on the stream's first answer for their usage.
  const showRefreshLine = useRefreshHint(showsAccounts && !live && offlineBanner === null)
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

  const selectAccount = useCallback(
    async (provider: ProviderKey, accountId: string | null) => {
      if (!client) {
        return
      }
      const codexTarget = provider === 'codex' ? snapshot?.rateLimits.codexTarget : null
      if (provider === 'codex' && !codexTarget) {
        return
      }
      setBusyAccountId(accountId ?? `${provider}:default`)
      const method =
        provider === 'claude'
          ? 'accounts.selectClaude'
          : codexTarget?.runtime === 'wsl'
            ? 'accounts.selectCodexForTarget'
            : 'accounts.selectCodex'
      const title = t('accounts.screen.switchFailed', 'Could not switch account')
      try {
        // Use distinct WSL-targeted RPC: older hosts silently strip unknown fields, so version skew must fail before mutation.
        const params =
          codexTarget?.runtime === 'wsl' ? { accountId, target: codexTarget } : { accountId }
        const res = await client.sendRequest(method, params)
        if (!res.ok) {
          triggerError()
          setNotice({ title, message: res.error.message })
        } else {
          // Refresh optimistically so disconnected subscription cannot delay feedback.
          await refresh()
        }
      } catch (e) {
        triggerError()
        setNotice({ title, message: e instanceof Error ? e.message : String(e) })
      } finally {
        setBusyAccountId(null)
      }
    },
    [client, refresh, snapshot, t]
  )

  const renderProviderSection = (provider: ProviderKey) => {
    if (!snapshot) {
      return null
    }
    const state = provider === 'claude' ? snapshot.claude : snapshot.codex
    const activeAccountId =
      provider === 'codex' && snapshot.codex.activeAccountIdsByRuntime
        ? getActiveCodexAccountIdForRateLimitTarget(snapshot)
        : state.activeAccountId
    const activeUsage = getActiveProviderRateLimits(snapshot, provider)
    const readingFor = getAccountUsageReadings(snapshot, provider)
    const sysUsage = getSystemDefaultProviderUsage(snapshot, provider, activeAccountId, readingFor)
    const activeAcct = state.accounts.find((a) => a.id === activeAccountId) ?? null
    const sel = activeAcct ? readingFor(activeAcct) : sysUsage.limits
    const resetCredit = provider === 'codex' ? getCodexResetCreditSummary(sel, now, t) : null
    // Stored rows may name a selection or Codex target the desktop has since changed.
    const switchBlocked = busyAccountId !== null || resettingCodex || !live
    const Logo = provider === 'claude' ? ClaudeIcon : OpenAIIcon
    const spinner = <Spinner />
    return (
      <AccountsSection
        header={getProviderDisplayName(provider)}
        logo={<Logo size={16} />}
        first={provider === 'claude'}
      >
        {/* A blocked row drops its press instead of dimming, so the picked one keeps full contrast. */}
        <AccountRow
          key="default"
          title={t('accounts.screen.default', 'System default')}
          subtitle={t('accounts.screen.agentLogin', "Use the agent's own login")}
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
          accessory={busyAccountId === `${provider}:default` ? spinner : undefined}
          selected={activeAccountId === null}
          onPress={switchBlocked ? undefined : () => void selectAccount(provider, null)}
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
          const detail =
            provider === 'codex' ? getCodexAccountDisplayDetail(account, state.accounts) : null
          const signedOutRow = signIn.rowFor(provider, account, activeAccountId, snapshot)
          const { signedOut, offerSignIn } = signedOutRow
          return (
            <AccountRow
              key={account.id}
              title={title}
              titleEllipsis="email"
              subtitle={
                [title === account.email ? null : account.email, detail, signedOutRow.note]
                  .filter(Boolean)
                  .join(' · ') || undefined
              }
              {...signedOutRow.props}
              accessibilityLabel={signedOutRow.label(
                provider === 'codex'
                  ? getCodexAccountDisplayLabel(account, state.accounts)
                  : getManagedAccountInlineLabel(account)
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
              accessory={busyAccountId === account.id ? spinner : undefined}
              selected={isActive}
              onPress={
                offerSignIn
                  ? () => signIn.start({ provider, accountId: account.id })
                  : switchBlocked || isActive || signedOut
                    ? undefined
                    : () => void selectAccount(provider, account.id)
              }
            />
          )
        })}
        {signIn.addRow(provider, state.accounts)}
        {resetCredit && codexResetSupported && resetScope && connState === 'connected' ? (
          <CodexResetCreditAction
            key="codex-reset"
            summary={resetCredit}
            scopeLabel={resetScopeLabel}
            busy={resettingCodex}
            disabled={resettingCodex || busyAccountId !== null || connState !== 'connected'}
            onPress={confirmCodexReset}
          />
        ) : null}
      </AccountsSection>
    )
  }

  return (
    <View className="flex-1 bg-background-grouped" style={{ paddingTop: insets.top }}>
      <NavBar
        grouped
        style={{ backgroundColor: uiColors.backgroundGrouped }}
        leading={
          <IconButton
            icon={ChevronLeft}
            onPress={() => router.back()}
            accessibilityLabel={t('common.back', 'Back')}
          />
        }
        title={t('accounts.screen.title', 'Accounts')}
        subtitle={hostName || undefined}
        refreshing={showRefreshLine}
        trailing={
          <IconButton
            icon={refreshing ? RefreshingIcon : RefreshCw}
            onPress={() => void refresh()}
            disabled={!client || refreshing || connState !== 'connected'}
            accessibilityLabel={t('accounts.screen.refreshAccounts', 'Refresh accounts')}
          />
        }
      />

      <ScrollView
        contentContainerStyle={{
          flexGrow: showsAccounts ? undefined : 1,
          paddingBottom: insets.bottom + 24
        }}
      >
        {!showsAccounts ? (
          <MobileAccountsLoadState
            connState={connState}
            hostName={hostName}
            error={error}
            onRetry={() => void refresh()}
            onReconnect={hostId && forceReconnect ? () => void forceReconnect(hostId) : null}
            onRepair={() => router.push('/pair-scan')}
          />
        ) : (
          <>
            {offlineBanner ? (
              <View className="px-4 pt-2">
                <HostOfflineBanner
                  hostName={hostName}
                  offline={offlineBanner.offline}
                  asOf={offlineBanner.asOf}
                  onRetry={offlineBanner.retry}
                />
              </View>
            ) : null}
            {renderProviderSection('claude')}
            {renderProviderSection('codex')}
            <ProviderAccountSections
              client={client}
              live={live}
              snapshot={snapshot}
              now={now}
              reloadKey={providerAccountsReload}
              busyAccountId={busyAccountId}
              switchBlocked={busyAccountId !== null || resettingCodex || !live}
              onBusyAccountId={setBusyAccountId}
              onSwitched={refresh}
              onNotice={setNotice}
              onToast={showToast}
            />
            {signIn.supported ? null : <ManageOnDesktopHint />}
          </>
        )}
      </ScrollView>
      {signIn.overlay}
      <Dialog
        visible={codexResetConfirmation !== null}
        title={codexResetConfirmation?.title ?? ''}
        message={codexResetConfirmation?.message}
        cancelLabel={t('common.cancel', 'Cancel')}
        confirmLabel={t('accounts.screen.useReset', 'Use reset')}
        onConfirm={acceptCodexReset}
        onClose={cancelCodexReset}
      />
      <Toast toast={toast} bottomInset={insets.bottom} onDismiss={dismissToast} />
      {/* Dialog has no single-button form, so the after-the-fact notice keeps ConfirmModal. */}
      <ConfirmModal
        visible={notice !== null}
        title={notice?.title ?? ''}
        message={notice?.message}
        confirmLabel={t('common.ok', 'OK')}
        cancelLabel={null}
        onCancel={() => setNotice(null)}
      />
    </View>
  )
}

function RefreshingIcon() {
  return <Spinner />
}
