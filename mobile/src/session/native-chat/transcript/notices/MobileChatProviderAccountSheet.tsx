import { callAgentSession } from '../../agent-session/mobile-structured-agent-session-rpc'
import { useOptionalHostProtocolGates } from '../../../../components/host-connection/host-protocol-gates-context'
import { KEPT_CLAUDE_CREATE } from '#shared/terminal/pty/lifecycle/pane-attach-only-view'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { useMobileAntigravityChatAccountSheet } from './MobileAntigravityChatAccountSheet'
import type { MobileNativeChatNoticeView } from './mobile-native-chat-notice-context'
import type { MobileNativeChatUsageLimit } from '../../status/use-mobile-native-chat-usage-limit'
import { Text, View } from 'react-native'
import { PickerListDrawer } from '../../../../components/sheets/PickerListDrawer'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { getManagedAccountPrimaryLabel } from '#shared/agent-accounts/managed-account-display-names'
import { getProviderDisplayName } from '#shared/agent-usage/display/usage-provider-windows'
import { getActiveCodexAccountIdForRateLimitTarget } from '../../../../accounts/usage/codex-reset-credit'
import { accountSignedOut } from '../../../../accounts/sign-in/use-accounts-screen-sign-in'
import { getCodexAccountDisplayDetail } from '#shared/agent-accounts/codex-account-display-label'
import { useMobileAccountsSnapshot } from '../../../../accounts/use-mobile-accounts-snapshot'
import {
  accountPlace,
  accountPlaceNames,
  systemDefaultPlace
} from '../../../../accounts/account-place'
import { requestProviderAccountSelect } from '../../../../accounts/provider-account-select'
import {
  getAccountUsageReadings,
  type ProviderKey
} from '../../../../accounts/usage/usage-selectors'
import { usageAfterReset } from '#shared/agent-usage/display/usage-after-reset'
import { spentLimitWindowsUntil } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { usageBarFill } from '../../../../accounts/usage/UsageBar'
import { useUsagePercentageDisplay } from '../../../../accounts/usage/usage-percentage-display-preference'
import type { ProviderRateLimits } from '../../../../accounts/accounts-snapshot'
import { mobileUsageLimitClock } from '../../../../bots/core/mobile-usage-limit-copy'
import { useLastConnectedAt } from '../../../../transport/connection/client-context-connection-metrics'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { hostRpcErrorText } from '../../../../transport/rpc/rpc-refusal-message'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useNow } from '../../../../hooks/use-now'
import { failToast } from '../../../../components/feedback/fail-toast'

const SYSTEM_DEFAULT_ID = ''

/** The usage-limit card's account links and their sheets: Antigravity's saved accounts, else the
 *  Claude or Codex drawer, else the host's Accounts page. */
export function useMobileChatAccountSheets(
  agent: string,
  host: ChatAccountHost,
  usageLimit: MobileNativeChatUsageLimit | null | undefined,
  openAccounts: (() => void) | undefined,
  onToast: ((message: string, durationMs?: number) => void) | undefined
): {
  links: Pick<MobileNativeChatNoticeView, 'openAccounts' | 'openAntigravityAccounts'>
  sheets: ReactNode
} {
  const agy = useMobileAntigravityChatAccountSheet(usageLimit?.antigravityAccounts, onToast)
  const provider = useMobileChatProviderAccountSheet(agent, host, openAccounts, onToast)
  const links = useMemo(
    () => ({
      ...(provider.open ? { openAccounts: provider.open } : {}),
      ...(agy.open ? { openAntigravityAccounts: agy.open } : {})
    }),
    [provider.open, agy.open]
  )
  return {
    links,
    sheets: (
      <>
        {agy.sheet}
        {provider.sheet}
      </>
    )
  }
}

type ChatAccountHost = {
  limitedChat?: { sessionId: string; turnItemId: string }
  hostId: string | undefined
  client: RpcClient | null
  connState: ConnectionState
}

/** A Claude or Codex chat's "Switch account": its agent's accounts on the paired host in a drawer,
 *  instead of the host's whole Accounts page. Other agents keep `openAccounts`. */
function useMobileChatProviderAccountSheet(
  agent: string,
  host: ChatAccountHost,
  openAccounts: (() => void) | undefined,
  onToast: ((message: string) => void) | undefined
): { open: (() => void) | undefined; sheet: ReactNode } {
  const provider: ProviderKey | null = agent === 'claude' || agent === 'codex' ? agent : null
  const [visible, setVisible] = useState(false)
  const close = useCallback(() => setVisible(false), [])
  const open = useCallback(() => setVisible(true), [])
  // Why a ref: the session's toast callback may change identity every render.
  const toastRef = useRef(onToast)
  useLayoutEffect(() => {
    toastRef.current = onToast
  }, [onToast])
  const toast = useCallback((message: string) => toastRef.current?.(message), [])
  const { hostId } = host
  // Offline, the stored list may name a selection the desktop has since changed: Accounts says so.
  const offered =
    provider !== null &&
    hostId !== undefined &&
    host.connState === 'connected' &&
    openAccounts &&
    onToast
  // A drop while it loads or shows closes it for good, so a reconnect does not reopen it unasked.
  if (!offered && visible) {
    setVisible(false)
  }
  return {
    open: offered ? open : openAccounts,
    // Mounted only while open, so a chat reads its host's accounts only when asked.
    sheet:
      offered && visible ? (
        <MobileChatProviderAccountSheet
          provider={provider}
          host={{ ...host, hostId }}
          onClose={close}
          onNoChoice={() => {
            close()
            openAccounts()
          }}
          onToast={toast}
        />
      ) : null
  }
}

function MobileChatProviderAccountSheet({
  provider,
  host,
  onClose,
  onNoChoice,
  onToast
}: {
  provider: ProviderKey
  host: ChatAccountHost & { hostId: string }
  onClose: () => void
  /** No saved account to pick, or no list to read: today's Accounts page instead. */
  onNoChoice: () => void
  onToast: (message: string) => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const { hostId, client, connState } = host
  const gates = useOptionalHostProtocolGates()
  const limitedChat =
    provider === 'claude' && gates?.hostCapabilities.includes(KEPT_CLAUDE_CREATE)
      ? host.limitedChat
      : undefined
  const lastConnectedAt = useLastConnectedAt(hostId)
  const accounts = useMobileAccountsSnapshot({ hostId, client, connState, lastConnectedAt })
  const { snapshot, error } = accounts
  const saved = accounts.orderedAccounts[provider]
  const now = useNow(60_000, true)
  // A stored empty list may predate accounts the desktop has since added: wait for the live one.
  const noChoice = error !== null || (accounts.live && saved.length === 0)
  useEffect(() => {
    if (noChoice) {
      onNoChoice()
    }
  }, [noChoice, onNoChoice])
  const activeId = snapshot
    ? ((provider === 'codex' && snapshot.codex.activeAccountIdsByRuntime
        ? getActiveCodexAccountIdForRateLimitTarget(snapshot)
        : snapshot[provider].activeAccountId) ?? SYSTEM_DEFAULT_ID)
    : null
  const [chatAccount, setChatAccount] = useState<string>()
  const sessionId = limitedChat?.sessionId
  useEffect(() => {
    if (!client || !sessionId) {
      return
    }
    let current = true
    void callAgentSession(client, 'agentSession.options', { sessionId }).then(
      ({ limitedClaudeAccountId: id }) => {
        if (current) {
          setChatAccount(id === null ? SYSTEM_DEFAULT_ID : id)
        }
      },
      () => {}
    )
    return () => {
      current = false
    }
  }, [client, sessionId])
  const selectedId = limitedChat ? chatAccount : activeId
  const readingFor = snapshot ? getAccountUsageReadings(snapshot, provider) : null
  const placeName = accountPlaceNames(saved)
  const defaultPlace = snapshot && systemDefaultPlace(snapshot, provider)
  const items = [
    {
      id: SYSTEM_DEFAULT_ID,
      label: cliLoginLabel(provider, t),
      detail: (defaultPlace && placeName(defaultPlace)) ?? undefined,
      usage: readingFor?.(null) ?? null
    },
    ...saved.map((account) => {
      const label = getManagedAccountPrimaryLabel(account)
      const signedOut =
        snapshot !== null && accountSignedOut(provider, account, activeId || null, snapshot)
      // Codex logins can share an email across workspaces; the Accounts page tells them apart the same way.
      const workspace =
        provider === 'codex'
          ? getCodexAccountDisplayDetail(account, snapshot?.codex.accounts ?? [])
          : null
      const detail = [
        label === account.email ? null : account.email,
        workspace,
        placeName(accountPlace(account)),
        signedOut ? t('accounts.screen.signedOut', 'Signed out') : null
      ]
      return {
        id: account.id,
        label,
        detail: detail.filter(Boolean).join(' · ') || undefined,
        signedOut,
        usage: signedOut ? null : (readingFor?.(account) ?? null)
      }
    })
  ]
  const select = (item: (typeof items)[number]): void => {
    const accountId = item.id
    // Signing an account in again lives on the Accounts page.
    if ('signedOut' in item && item.signedOut) {
      onNoChoice()
      return
    }
    if (!client || accountId === selectedId) {
      return
    }
    requestProviderAccountSelect(client, snapshot, provider, accountId || null, limitedChat).catch(
      (e: unknown) => {
        const title = t('accounts.screen.switchFailed', 'Could not switch account')
        const message = hostRpcErrorText(e, t)
        failToast(onToast, message ? `${title}. ${message}` : title)
      }
    )
  }
  const agent = getProviderDisplayName(provider)
  return (
    <PickerListDrawer
      visible={accounts.live && !noChoice}
      title={t('chat.usageLimit.providerAccounts', '{{agent}} account', { agent })}
      items={items}
      selectedId={selectedId ?? 'unknown'}
      onSelect={select}
      onClose={onClose}
      renderDetail={(item) => <AccountUsageLine limits={item.usage} now={now} />}
      accessibilityLabelFor={(item) => [item.label, item.detail].filter(Boolean).join(', ')}
      footnote={
        limitedChat
          ? t(
              'chat.usageLimit.claudeAccountNote',
              'Moves this chat and sets the account for new Claude chats.'
            )
          : t(
              'chat.usageLimit.providerAccountsNote',
              'Changes the account for every {{agent}} chat on this computer.',
              { agent }
            )
      }
    />
  )
}

/** The account's fullest account-wide window as a small meter, then "Out until 3:40 PM" while
 *  it blocks every turn, else "38% used". Model-only windows and usable extra usage never read as out. */
function AccountUsageLine({
  limits: reading,
  now
}: {
  limits: ProviderRateLimits | null
  now: number
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const display = useUsagePercentageDisplay()
  const limits = reading && usageAfterReset(reading, now)
  const used = limits
    ? Math.max(
        ...[limits.session, limits.weekly, limits.monthly].map(
          (window) => window?.usedPercent ?? -1
        )
      )
    : -1
  if (!limits || used < 0) {
    return null
  }
  const { shown, color } = usageBarFill(used, false, display, colors)
  // The phone does not read extra usage's balance, so any enabled overage keeps "Out until" off.
  const extra = limits.extraUsage
  const overage = typeof extra === 'object' && extra !== null && 'enabled' in extra && extra.enabled
  const spentUntil = overage
    ? undefined
    : spentLimitWindowsUntil([limits.session, limits.weekly, limits.monthly], Infinity)
  const words =
    typeof spentUntil === 'number' && spentUntil > now
      ? t('chat.usageLimit.accountOutUntil', 'Out until {{time}}', {
          time: mobileUsageLimitClock(spentUntil, now, locale)
        })
      : display === 'remaining'
        ? t('accounts.usage.percentLeft', '{{value}}% left', { value: shown })
        : t('chat.usageLimit.accountPercentUsed', '{{value}}% used', { value: shown })
  return (
    <View style={styles.line}>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${shown ?? 0}%`, backgroundColor: color }]} />
      </View>
      <Text style={styles.words}>{words}</Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.xs
  },
  track: {
    width: 44,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.translucentFill,
    overflow: 'hidden'
  },
  fill: { height: '100%', borderRadius: 2 },
  words: { ...type.meta, color: colors.textMuted }
}))
