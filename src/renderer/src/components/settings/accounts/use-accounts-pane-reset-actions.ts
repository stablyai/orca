import { type ComponentProps, useState } from 'react'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { getManagedAccountPrimaryLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { CodexResetConfirmation } from '../../status-bar/accounts/CodexResetCredits'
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

function matchesLiveLocalSelection(accountId: string): boolean {
  const { settings, rateLimits } = useAppStore.getState()
  const activeId =
    settings?.activeCodexManagedAccountIdsByRuntime?.host ??
    settings?.activeCodexManagedAccountId ??
    null
  return (
    activeId === accountId &&
    rateLimits.codex?.usageMetadata?.readingAccount?.accountId === accountId
  )
}

export function useAccountsPaneResetActions(
  model: AccountsPaneSectionModel,
  context: {
    scopeEnvironmentId: string | null
    refreshScopeKey: string
    wslHostDistro: string | null
    codexSectionShown: boolean
    roster: ReturnType<typeof useAccountsPaneRoster>
  }
): {
  codexReset: AccountsPaneCodexResetAction
  resetDialogProps: ComponentProps<typeof CodexResetConfirmation>
} {
  const { scopeEnvironmentId, refreshScopeKey, wslHostDistro, codexSectionShown, roster } = context
  const {
    isRemoteAccountScope,
    accountRuntime,
    accountRuntimeSentenceLabel,
    accountRuntimeUnavailable,
    activeCodexAccountId,
    codexAccounts,
    codexRateLimits,
    codexRateLimitTarget
  } = model
  const liveLocalActiveCodexAccountId = useAppStoreKey(
    'settings',
    (settings) =>
      settings?.activeCodexManagedAccountIdsByRuntime?.host ??
      settings?.activeCodexManagedAccountId ??
      null
  )
  const [activeResetTarget, setActiveResetTarget] = useState<{
    scopeKey: string
    accountId: string
  } | null>(null)

  const remoteRateLimits =
    scopeEnvironmentId && roster.ownerUsage?.environmentId === scopeEnvironmentId
      ? roster.ownerUsage.rateLimits
      : null
  const liveCodexLimits = isRemoteAccountScope ? (remoteRateLimits?.codex ?? null) : codexRateLimits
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
  const hostResetAllowed =
    !accountRuntimeUnavailable && accountRuntime.runtime === 'host' && !wslHostDistro

  const codexReset = useCodexResetAction(
    liveCodexLimits ?? EMPTY_CODEX_LIMITS,
    scopeEnvironmentId,
    remoteHostSnapshot,
    codexSectionShown,
    codexSectionShown && hostResetAllowed && localSelectionMatchesLive && liveCodexLimits !== null
  )

  const activeResetAccountId =
    (codexReset.isRedeemingReset || codexReset.resetConfirmOpen || codexReset.resetFailed) &&
    activeResetTarget?.scopeKey === refreshScopeKey
      ? activeResetTarget.accountId
      : null

  const resetAccountId = isRemoteAccountScope
    ? codexReset.confirmedResetAccountId
    : (activeResetAccountId ?? activeCodexAccountId)
  const resetAccount = resetAccountId
    ? codexAccounts.accounts.find((entry) => entry.id === resetAccountId)
    : undefined

  const resetDialogProps: ComponentProps<typeof CodexResetConfirmation> = {
    open: codexReset.resetConfirmOpen,
    onOpenChange: codexReset.setResetConfirmOpen,
    skipFutureResetConfirm: codexReset.skipFutureResetConfirm,
    onSkipChange: codexReset.setSkipFutureResetConfirm,
    isRedeemingReset: codexReset.isRedeemingReset,
    onConfirm: () => {
      if (
        !isRemoteAccountScope &&
        activeResetAccountId &&
        !matchesLiveLocalSelection(activeResetAccountId)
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
    codexReset: {
      canRedeem: codexReset.canRedeemReset,
      creditCount: codexReset.resetCreditCount ?? 0,
      isRedeeming: codexReset.isRedeemingReset,
      redeemingAccountId: activeResetAccountId,
      failed: codexReset.resetFailed,
      onReset: (accountId: string) => {
        if (!isRemoteAccountScope && !matchesLiveLocalSelection(accountId)) {
          return
        }
        setActiveResetTarget({ scopeKey: refreshScopeKey, accountId })
        codexReset.handleResetMenuSelect()
      }
    },
    resetDialogProps
  }
}
