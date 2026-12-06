import { type ComponentProps, useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getProviderAccountsOwnerKey,
  type ProviderAccountsSnapshot
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { getManagedAccountPrimaryLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { useAppStore } from '../../../store/index'
import type { LocalAccountRuntime } from '../../../lib/provider-accounts/account-runtime-label'
import type { CodexResetConfirmation } from '../../status-bar/accounts/CodexResetCredits'
import { useCodexResetAction } from '../../status-bar/accounts/use-codex-reset-action'
import type { AccountsPaneSectionModel, AccountsPaneUsageActions } from './accounts-pane-types'
import type { useAccountsPaneRoster } from './use-accounts-pane-roster'

const REMOTE_USAGE_REFRESH_TIMEOUT_MS = 30_000

const EMPTY_CODEX_LIMITS: ProviderRateLimits = {
  provider: 'codex',
  session: null,
  weekly: null,
  updatedAt: 0,
  error: null,
  status: 'idle'
}

type RosterState = ReturnType<typeof useAccountsPaneRoster>

async function executeProviderUsageRefresh({
  provider,
  isRemoteAccountScope,
  scopeEnvironmentId,
  accountRuntime,
  applyRemoteUsageSnapshot,
  isCurrentAccountOwner,
  isMounted,
  onSettled
}: {
  provider: 'claude' | 'codex'
  isRemoteAccountScope: boolean
  scopeEnvironmentId: string | null
  accountRuntime: LocalAccountRuntime
  applyRemoteUsageSnapshot: RosterState['applyRemoteUsageSnapshot']
  isCurrentAccountOwner: () => boolean
  isMounted: () => boolean
  onSettled: () => void
}): Promise<void> {
  try {
    if (isRemoteAccountScope && scopeEnvironmentId) {
      const snapshot = await callRuntimeRpc<ProviderAccountsSnapshot>(
        { kind: 'environment', environmentId: scopeEnvironmentId },
        'accounts.list',
        { refreshUsage: true, displayedAccounts: [provider] },
        { timeoutMs: REMOTE_USAGE_REFRESH_TIMEOUT_MS }
      )
      if (isMounted() && isCurrentAccountOwner()) {
        applyRemoteUsageSnapshot(scopeEnvironmentId, snapshot.rateLimits)
      }
    } else {
      const target: RateLimitRuntimeTarget = {
        runtime: accountRuntime.runtime,
        wslDistro: accountRuntime.wslDistro ?? null
      }
      const store = useAppStore.getState()
      const tasks =
        provider === 'claude'
          ? [
              store.refreshClaudeRateLimitsForTarget(target),
              ...(target.runtime === 'host' ? [store.fetchInactiveClaudeAccountUsage()] : [])
            ]
          : [
              store.refreshCodexRateLimitsForTarget(target),
              ...(target.runtime === 'host' ? [store.fetchInactiveCodexAccountUsage()] : [])
            ]
      await Promise.allSettled(tasks)
    }
  } catch {
    // Errors keep the last good reading; the host stream or store publishes any failure state.
  } finally {
    onSettled()
  }
}

export function useAccountsPaneUsageActions(
  model: AccountsPaneSectionModel,
  context: {
    isCurrentAccountOwner: () => boolean
    wslHostDistro: string | null
    codexSectionShown: boolean
    roster: RosterState
  }
): {
  usageActions: AccountsPaneUsageActions
  codexResetDialogProps: ComponentProps<typeof CodexResetConfirmation>
} {
  const { isCurrentAccountOwner, wslHostDistro, codexSectionShown, roster } = context
  const accountOwnerKey = getProviderAccountsOwnerKey(model.accountOwner)
  const scopeEnvironmentId = runtimeTargetEnvironmentId(model.accountOwner)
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
  const [refreshing, setRefreshing] = useState<{ claude: boolean; codex: boolean }>({
    claude: false,
    codex: false
  })
  const inFlightRef = useRef<{ claude: Set<string>; codex: Set<string> }>({
    claude: new Set(),
    codex: new Set()
  })
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    setRefreshing({
      claude: inFlightRef.current.claude.has(accountOwnerKey),
      codex: inFlightRef.current.codex.has(accountOwnerKey)
    })
  }, [accountOwnerKey])

  const refreshProvider = (provider: 'claude' | 'codex'): void => {
    const activeSet = inFlightRef.current[provider]
    if (activeSet.has(accountOwnerKey) || accountRuntimeUnavailable) {
      return
    }
    const ownerAtStart = accountOwnerKey
    activeSet.add(ownerAtStart)
    setRefreshing((current) => ({ ...current, [provider]: true }))
    void executeProviderUsageRefresh({
      provider,
      isRemoteAccountScope,
      scopeEnvironmentId,
      accountRuntime,
      applyRemoteUsageSnapshot: roster.applyRemoteUsageSnapshot,
      isCurrentAccountOwner,
      isMounted: () => mountedRef.current,
      onSettled: () => {
        activeSet.delete(ownerAtStart)
        if (mountedRef.current && isCurrentAccountOwner()) {
          setRefreshing((current) => ({ ...current, [provider]: activeSet.has(ownerAtStart) }))
        }
      }
    })
  }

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
  const localTargetMatchesHost = isRemoteAccountScope || codexRateLimitTarget.runtime === 'host'
  const resetEnabled =
    codexSectionShown &&
    !accountRuntimeUnavailable &&
    accountRuntime.runtime === 'host' &&
    !wslHostDistro &&
    localTargetMatchesHost &&
    liveCodexLimits !== null

  const codexReset = useCodexResetAction(
    liveCodexLimits ?? EMPTY_CODEX_LIMITS,
    scopeEnvironmentId,
    remoteHostSnapshot,
    codexSectionShown,
    resetEnabled
  )
  const resetAccountId = isRemoteAccountScope
    ? codexReset.confirmedResetAccountId
    : activeCodexAccountId
  const resetAccount = resetAccountId
    ? codexAccounts.accounts.find((entry) => entry.id === resetAccountId)
    : undefined

  return {
    usageActions: {
      refreshingClaude: refreshing.claude,
      refreshingCodex: refreshing.codex,
      refreshClaude: () => refreshProvider('claude'),
      refreshCodex: () => refreshProvider('codex'),
      codexReset: {
        canRedeem: codexReset.canRedeemReset,
        creditCount: codexReset.resetCreditCount ?? 0,
        isRedeeming: codexReset.isRedeemingReset,
        failed: false,
        onReset: codexReset.handleResetMenuSelect
      }
    },
    codexResetDialogProps: {
      open: codexReset.resetConfirmOpen,
      onOpenChange: codexReset.setResetConfirmOpen,
      skipFutureResetConfirm: codexReset.skipFutureResetConfirm,
      onSkipChange: codexReset.setSkipFutureResetConfirm,
      isRedeemingReset: codexReset.isRedeemingReset,
      onConfirm: codexReset.handleConfirmReset,
      accountLabel: resetAccount ? getManagedAccountPrimaryLabel(resetAccount) : undefined,
      hostLabel: isRemoteAccountScope ? accountRuntimeSentenceLabel : undefined
    }
  }
}
