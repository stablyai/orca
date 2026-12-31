import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import {
  ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
  PHONE_PROVIDER_ACCOUNT_SWITCH_RUNTIME_CAPABILITY
} from '#shared/remote-runtime/protocol/account-runtime-capabilities'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import {
  getOptionalEmailAccountInlineLabel,
  getOptionalEmailAccountPrimaryLabel
} from '#shared/agent-accounts/managed-account-display-names'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { startRuntimeCapabilityProbe } from '../transport/connection/runtime-capability-probe'
import {
  ANTIGRAVITY_HOST_TARGET,
  listAntigravityAccounts,
  type AntigravityAccountState
} from './provider-account-operations'
import { useThemedStyles } from '../theme/themed-styles'
import { stylesSheet } from './mobile-accounts-screen-styles'
import { hasWindowsOrPrepaidBalance } from '#shared/agent-usage/display/usage-provider-windows'
import type {
  AntigravityAccountRowUsage,
  AntigravityAccountSectionView,
  PendingAntigravityMobileSwitch
} from './antigravity-account-usage-view'
import { EarlierUsageContext, ProviderUsageWindows } from './ProviderUsageWindows'
import { UsageStatusNote } from './usage/UsageStatusNote'
import { WaitSpinner } from '../components/feedback/WaitSpinner'

type ProviderAccountSwitch = {
  /** The host takes a phone's OpenCode, Devin and Antigravity switches. */
  supported: boolean
  /** Saved agy accounts on the host, or null where the phone can't switch them. */
  antigravity: AntigravityAccountState | null
  pendingSwitch: PendingAntigravityMobileSwitch | null
  replaceAntigravity: (next: AntigravityAccountState, priorStreamActiveId: string | null) => void
  clearPendingSwitch: () => void
  reloadAntigravity: (() => void) | null
}

export function useProviderAccountSwitch(
  client: RpcClient | null,
  live: boolean,
  reloadKey: number
): ProviderAccountSwitch {
  const [supported, setSupported] = useState(false)
  const [antigravity, setAntigravity] = useState<AntigravityAccountState | null>(null)
  const [pendingSwitch, setPendingSwitch] = useState<PendingAntigravityMobileSwitch | null>(null)
  const [listing, setListing] = useState(false)
  const [antigravityReloadKey, setAntigravityReloadKey] = useState(0)
  // A select replaces the list. A list that started earlier must not write back over it.
  const generation = useRef(0)
  const replaceAntigravity = useCallback(
    (next: AntigravityAccountState, priorStreamActiveId: string | null): void => {
      generation.current += 1
      setAntigravity(next)
      setPendingSwitch(
        priorStreamActiveId !== next.activeAccountId
          ? { targetId: next.activeAccountId, priorStreamActiveId }
          : null
      )
    },
    []
  )
  const clearPendingSwitch = useCallback((): void => {
    setPendingSwitch(null)
  }, [])
  const reloadAntigravity = useCallback((): void => {
    setAntigravityReloadKey((value) => value + 1)
  }, [])

  useEffect(() => {
    if (!client || !live) {
      setListing(false)
      setPendingSwitch(null)
      return
    }
    let cancelled = false
    setListing(true)
    // Older hosts list these accounts but refuse a phone's switch, so they get no section.
    const stop = startRuntimeCapabilityProbe(client, (capabilities) => {
      if (cancelled) {
        return
      }
      const switchable = capabilities.includes(PHONE_PROVIDER_ACCOUNT_SWITCH_RUNTIME_CAPABILITY)
      setSupported(switchable)
      if (!switchable || !capabilities.includes(ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY)) {
        setListing(false)
        setAntigravity(null)
        setPendingSwitch(null)
        return
      }
      const listedAt = generation.current
      void listAntigravityAccounts
        .request(client, ANTIGRAVITY_HOST_TARGET)
        .then((response) => {
          if (!cancelled && generation.current === listedAt) {
            const next = listAntigravityAccounts.interpret(response)
            setAntigravity(next)
            setPendingSwitch((current) =>
              current && next.activeAccountId !== current.targetId ? null : current
            )
          }
        })
        // A failed read keeps the last list.
        .catch(() => {})
        .finally(() => {
          if (!cancelled) {
            setListing(false)
          }
        })
    })
    return () => {
      cancelled = true
      stop()
    }
  }, [client, live, reloadKey, antigravityReloadKey])
  return {
    supported,
    antigravity,
    pendingSwitch,
    replaceAntigravity,
    clearPendingSwitch,
    reloadAntigravity: listing ? null : reloadAntigravity
  }
}

export function AntigravityAccountSection({
  view,
  now,
  picked,
  switchBlocked,
  onSelect
}: {
  view: AntigravityAccountSectionView
  now: number
  /** The account tapped last, while it is being switched to. */
  picked: string | null | undefined
  switchBlocked: boolean
  onSelect: (accountId: string | null) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const earlier = useContext(EarlierUsageContext)
  if (view.rows.length === 0 && !view.cliLogin) {
    return null
  }
  const renderUsageDetail = (usage: AntigravityAccountRowUsage) => {
    if (usage.kind === 'none' || (usage.kind === 'fetching' && earlier)) {
      return undefined
    }
    if (usage.kind === 'fetching') {
      return <WaitSpinner style={styles.fetchingDetail} />
    }
    if (usage.kind === 'cached') {
      return <ProviderUsageWindows limits={usage.limits} now={now} />
    }
    return (
      <>
        {hasWindowsOrPrepaidBalance(usage.limits) ? (
          <ProviderUsageWindows
            limits={usage.limits}
            now={now}
            isFetching={usage.limits.status === 'fetching'}
          />
        ) : null}
        <UsageStatusNote limits={usage.limits} />
      </>
    )
  }
  return (
    <View>
      <SectionHeader
        title={TUI_AGENT_DISPLAY_NAMES.antigravity}
        icon={<MobileAgentIcon agentId="antigravity" size={14} />}
      />
      <ListGroup>
        {view.cliLogin ? (
          <ListRow
            title={cliLoginLabel('antigravity', t)}
            subtitle={t('accounts.screen.agentLogin', "Use the agent's own login")}
            detail={renderUsageDetail(view.cliLogin.usage)}
            accessory={
              picked === null ? (
                <ActivityIndicator size="small" color={colors.textSecondary} />
              ) : undefined
            }
            selected={view.cliLogin.active}
            onPress={
              switchBlocked || (picked === undefined ? view.cliLogin.active : picked === null)
                ? undefined
                : () => onSelect(null)
            }
          />
        ) : null}
        {view.rows.map((row) => {
          const savedLabel = t('accounts.screen.antigravitySaved', 'Saved Google account')
          const title = getOptionalEmailAccountPrimaryLabel(row, savedLabel)
          const noteText =
            row.note === 'launchesUse'
              ? t('accounts.screen.antigravityLaunchesUse', 'New agy launches use this account')
              : row.note === 'loginNow'
                ? t('accounts.screen.antigravityLoginNow', "agy's login right now")
                : null
          const subtitle =
            [row.email && title !== row.email ? row.email : null, noteText]
              .filter(Boolean)
              .join(' · ') || undefined
          return (
            <ListRow
              key={row.id}
              title={title}
              titleEllipsis="email"
              subtitle={subtitle}
              accessibilityLabel={getOptionalEmailAccountInlineLabel(row, savedLabel)}
              detail={renderUsageDetail(row.usage)}
              accessory={
                picked === row.id ? (
                  <ActivityIndicator size="small" color={colors.textSecondary} />
                ) : undefined
              }
              selected={row.active}
              onPress={
                switchBlocked || (picked === undefined ? row.current : picked === row.id)
                  ? undefined
                  : () => onSelect(row.id)
              }
            />
          )
        })}
      </ListGroup>
      {view.changed ? (
        <Text style={styles.groupNote}>
          {t(
            'accounts.screen.antigravityChanged',
            'The native account changed. Select a saved account again before launching agy.'
          )}
        </Text>
      ) : null}
    </View>
  )
}
