import { type ComponentProps, useState } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { getManagedAccountPrimaryLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getProviderAccountActiveIdForView } from '../../provider-accounts/provider-account-visibility'
import type { CodexResetConfirmation } from '../../status-bar/accounts/CodexResetCredits'
import { buildClaudeResetDialogProps } from '../../status-bar/accounts/claude-reset-slots'
import { formatClaudeResetTooltip } from '../../status-bar/accounts/claude-reset-copy'
import { useClaudeResetAction } from '../../status-bar/accounts/use-claude-reset-action'
import { useCodexResetAction } from '../../status-bar/accounts/use-codex-reset-action'
import type { AccountsPaneCodexResetAction, AccountsPaneSectionModel } from './accounts-pane-types'
import type { useAccountsPaneRoster } from './use-accounts-pane-roster'

const EMPTY_CODEX_LIMITS: ProviderRateLimits = {
  provider: 'codex',
  session: null,
  weekly: null,
  updatedAt: 0,
  error: null,
  status: 'idle'
}

function matchesLiveLocalSelection(provider: 'claude' | 'codex', accountId: string): boolean {
  const store = useAppStore.getState()
  const settings = store.settings
  const activeId =
    provider === 'claude'
      ? (settings?.activeClaudeManagedAccountIdsByRuntime?.host ??
        settings?.activeClaudeManagedAccountId ??
        null)
      : (settings?.activeCodexManagedAccountIdsByRuntime?.host ??
        settings?.activeCodexManagedAccountId ??
        null)
  const reading = provider === 'claude' ? store.rateLimits.claude : store.rateLimits.codex
  return activeId === accountId && reading?.usageMetadata?.readingAccount?.accountId === accountId
}

export function useAccountsPaneResetActions(
  model: AccountsPaneSectionModel,
  context: {
    scopeEnvironmentId: string | null
    refreshScopeKey: string
    wslHostDistro: string | null
    claudeSectionShown: boolean
    codexSectionShown: boolean
    roster: ReturnType<typeof useAccountsPaneRoster>
  }
): {
  claudeReset: AccountsPaneCodexResetAction
  codexReset: AccountsPaneCodexResetAction
  resetDialogProps: ComponentProps<typeof CodexResetConfirmation>
} {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const {
    scopeEnvironmentId,
    refreshScopeKey,
    wslHostDistro,
    claudeSectionShown,
    codexSectionShown,
    roster
  } = context
  const {
    isRemoteAccountScope,
    accountRuntime,
    accountRuntimeSentenceLabel,
    accountRuntimeUnavailable,
    activeCodexAccountId,
    claudeAccounts,
    codexAccounts,
    codexRateLimits,
    codexRateLimitTarget
  } = model
  const claudeRateLimits = useAppStoreKey('rateLimits', (rateLimits) => rateLimits.claude)
  const claudeRateLimitTarget = useAppStoreKey(
    'rateLimits',
    (rateLimits) => rateLimits.claudeTarget
  )
  const liveLocalActiveCodexAccountId = useAppStoreKey(
    'settings',
    (settings) =>
      settings?.activeCodexManagedAccountIdsByRuntime?.host ??
      settings?.activeCodexManagedAccountId ??
      null
  )
  const liveLocalActiveClaudeAccountId = useAppStoreKey(
    'settings',
    (settings) =>
      settings?.activeClaudeManagedAccountIdsByRuntime?.host ??
      settings?.activeClaudeManagedAccountId ??
      null
  )
  const [activeResetTarget, setActiveResetTarget] = useState<{
    scopeKey: string
    accountId: string
  } | null>(null)
  const [activeClaudeResetTarget, setActiveClaudeResetTarget] = useState<{
    scopeKey: string
    accountId: string
  } | null>(null)
  const [lastResetDialogProvider, setLastResetDialogProvider] = useState<'claude' | 'codex'>(
    'codex'
  )

  const activeClaudeAccountId = getProviderAccountActiveIdForView(claudeAccounts, accountRuntime)
  const remoteRateLimits =
    scopeEnvironmentId && roster.ownerUsage?.environmentId === scopeEnvironmentId
      ? roster.ownerUsage.rateLimits
      : null
  const liveCodexLimits = isRemoteAccountScope ? (remoteRateLimits?.codex ?? null) : codexRateLimits
  const liveClaudeLimits = isRemoteAccountScope
    ? (remoteRateLimits?.claude ?? null)
    : claudeRateLimits
  const remoteHostSnapshot: ProviderAccountsSnapshot | null =
    isRemoteAccountScope && remoteRateLimits
      ? {
          claude: roster.ownerClaudeAccounts,
          codex: roster.ownerCodexAccounts,
          rateLimits: remoteRateLimits
        }
      : null
  const localSelectionMatchesLive =
    isRemoteAccountScope ||
    (codexRateLimitTarget.runtime === 'host' &&
      activeCodexAccountId !== null &&
      liveLocalActiveCodexAccountId === activeCodexAccountId &&
      liveCodexLimits?.usageMetadata?.readingAccount?.accountId === activeCodexAccountId)
  const localClaudeSelectionMatchesLive =
    isRemoteAccountScope ||
    (claudeRateLimitTarget.runtime === 'host' &&
      activeClaudeAccountId !== null &&
      liveLocalActiveClaudeAccountId === activeClaudeAccountId &&
      liveClaudeLimits?.usageMetadata?.readingAccount?.accountId === activeClaudeAccountId)
  const hostResetAllowed =
    !accountRuntimeUnavailable && accountRuntime.runtime === 'host' && !wslHostDistro

  const codexReset = useCodexResetAction(
    liveCodexLimits ?? EMPTY_CODEX_LIMITS,
    scopeEnvironmentId,
    remoteHostSnapshot,
    codexSectionShown,
    codexSectionShown && hostResetAllowed && localSelectionMatchesLive && liveCodexLimits !== null,
    'settings'
  )
  const claudeReset = useClaudeResetAction(
    liveClaudeLimits,
    scopeEnvironmentId,
    remoteHostSnapshot,
    claudeSectionShown,
    claudeSectionShown &&
      hostResetAllowed &&
      localClaudeSelectionMatchesLive &&
      liveClaudeLimits !== null
  )

  const activeResetAccountId =
    (codexReset.isRedeemingReset || codexReset.resetConfirmOpen || codexReset.resetFailed) &&
    activeResetTarget?.scopeKey === refreshScopeKey
      ? activeResetTarget.accountId
      : null
  const activeClaudeResetAccountId =
    (claudeReset.isRedeemingReset || claudeReset.resetConfirmOpen || claudeReset.resetFailed) &&
    activeClaudeResetTarget?.scopeKey === refreshScopeKey
      ? activeClaudeResetTarget.accountId
      : null

  const resetAccountId = isRemoteAccountScope
    ? codexReset.confirmedResetAccountId
    : (activeResetAccountId ?? activeCodexAccountId)
  const resetAccount = resetAccountId
    ? codexAccounts.accounts.find((entry) => entry.id === resetAccountId)
    : undefined
  const claudeResetAccountId = isRemoteAccountScope
    ? claudeReset.confirmedAccountId
    : (activeClaudeResetAccountId ?? activeClaudeAccountId)
  const claudeResetAccount = claudeResetAccountId
    ? claudeAccounts.accounts.find((entry) => entry.id === claudeResetAccountId)
    : undefined
  const claudeResetTooltip =
    claudeReset.resetCreditCount !== null
      ? formatClaudeResetTooltip(
          claudeReset.offers,
          claudeReset.resetCreditCount,
          claudeReset.resetFailed,
          t
        )
      : undefined
  const claudeResetDialogProps = buildClaudeResetDialogProps(claudeReset, {
    t,
    intlLocale,
    accountLabel: claudeResetAccount
      ? getManagedAccountPrimaryLabel(claudeResetAccount)
      : undefined,
    hostLabel: isRemoteAccountScope ? accountRuntimeSentenceLabel : undefined,
    onConfirm: () => {
      if (
        !isRemoteAccountScope &&
        activeClaudeResetAccountId &&
        !matchesLiveLocalSelection('claude', activeClaudeResetAccountId)
      ) {
        claudeReset.setResetConfirmOpen(false)
        return
      }
      return claudeReset.handleConfirmReset()
    }
  })

  const codexResetDialogProps: ComponentProps<typeof CodexResetConfirmation> = {
    open: codexReset.resetConfirmOpen,
    onOpenChange: codexReset.setResetConfirmOpen,
    skipFutureResetConfirm: codexReset.skipFutureResetConfirm,
    onSkipChange: codexReset.setSkipFutureResetConfirm,
    isRedeemingReset: codexReset.isRedeemingReset,
    onConfirm: () => {
      if (
        !isRemoteAccountScope &&
        activeResetAccountId &&
        !matchesLiveLocalSelection('codex', activeResetAccountId)
      ) {
        codexReset.setResetConfirmOpen(false)
        return
      }
      return codexReset.handleConfirmReset()
    },
    accountLabel: resetAccount ? getManagedAccountPrimaryLabel(resetAccount) : undefined,
    hostLabel: isRemoteAccountScope ? accountRuntimeSentenceLabel : undefined
  }

  return {
    claudeReset: {
      canRedeem: claudeReset.canRedeemReset,
      creditCount: claudeReset.resetCreditCount ?? 0,
      isRedeeming: claudeReset.isRedeemingReset,
      redeemingAccountId: activeClaudeResetAccountId,
      failed: claudeReset.resetFailed,
      tooltip: claudeResetTooltip,
      onReset: (accountId: string) => {
        if (!isRemoteAccountScope && !matchesLiveLocalSelection('claude', accountId)) {
          return
        }
        setLastResetDialogProvider('claude')
        setActiveClaudeResetTarget({ scopeKey: refreshScopeKey, accountId })
        claudeReset.handleResetMenuSelect()
      }
    },
    codexReset: {
      canRedeem: codexReset.canRedeemReset,
      creditCount: codexReset.resetCreditCount ?? 0,
      isRedeeming: codexReset.isRedeemingReset,
      redeemingAccountId: activeResetAccountId,
      failed: codexReset.resetFailed,
      onReset: (accountId: string) => {
        if (!isRemoteAccountScope && !matchesLiveLocalSelection('codex', accountId)) {
          return
        }
        setLastResetDialogProvider('codex')
        setActiveResetTarget({ scopeKey: refreshScopeKey, accountId })
        codexReset.handleResetMenuSelect()
      }
    },
    resetDialogProps:
      lastResetDialogProvider === 'claude' && claudeResetDialogProps
        ? claudeResetDialogProps
        : codexResetDialogProps
  }
}
