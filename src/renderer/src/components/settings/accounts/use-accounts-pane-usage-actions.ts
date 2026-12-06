import { type ComponentProps, useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getProviderAccountsOwnerKey,
  type ProviderAccountsSnapshot
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { getManagedAccountPrimaryLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type {
  AttributedProviderUsage,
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

export function isSameRateLimitTarget(
  left: RateLimitRuntimeTarget,
  right: RateLimitRuntimeTarget
): boolean {
  return (
    left.runtime === right.runtime &&
    (left.runtime === 'host' ||
      (left.wslDistro ?? null)?.toLowerCase() === (right.wslDistro ?? null)?.toLowerCase())
  )
}

function stampTargetUsageReading(
  attributed: AttributedProviderUsage | undefined,
  target: RateLimitRuntimeTarget
): ProviderRateLimits | null {
  if (!attributed?.reading || attributed.accountId === null) {
    return null
  }
  const reading = attributed.reading
  if (reading.usageMetadata?.readingAccount || reading.usageMetadata?.attemptedAccount) {
    return reading
  }
  const slot = {
    accountId: attributed.accountId,
    runtime: target.runtime,
    wslDistro: target.runtime === 'wsl' ? (target.wslDistro ?? null) : null
  }
  return {
    ...reading,
    usageMetadata: {
      ...reading.usageMetadata,
      ...(reading.status === 'ok' ? { readingAccount: slot } : { attemptedAccount: slot })
    }
  }
}

async function requestRemoteProviderUsage(
  environmentId: string,
  provider: 'claude' | 'codex'
): Promise<ProviderAccountsSnapshot> {
  const send = (withProvider: boolean) =>
    callRuntimeRpc<ProviderAccountsSnapshot>(
      { kind: 'environment', environmentId },
      'accounts.list',
      {
        refreshUsage: true,
        ...(withProvider ? { refreshProvider: provider } : {}),
        displayedAccounts: [provider]
      },
      { timeoutMs: REMOTE_USAGE_REFRESH_TIMEOUT_MS }
    )
  try {
    return await send(true)
  } catch (error) {
    // Older remote hosts reject claude/codex refreshProvider; fall back to refreshUsage + displayedAccounts.
    if (hasRuntimeRpcErrorCode(error, 'invalid_argument')) {
      return await send(false)
    }
    throw error
  }
}

type ProviderUsageRefreshArgs = {
  provider: 'claude' | 'codex'
  isRemoteAccountScope: boolean
  scopeEnvironmentId: string | null
  accountRuntime: LocalAccountRuntime
  applyRemoteUsageSnapshot: RosterState['applyRemoteUsageSnapshot']
  applyLocalTargetUsage: RosterState['applyLocalTargetUsage']
  isCurrentScope: () => boolean
  isMounted: () => boolean
  onSettled: () => void
}

async function executeProviderUsageRefresh(args: ProviderUsageRefreshArgs): Promise<void> {
  const { provider, isRemoteAccountScope, scopeEnvironmentId, accountRuntime } = args
  try {
    if (isRemoteAccountScope && scopeEnvironmentId) {
      const snapshot = await requestRemoteProviderUsage(scopeEnvironmentId, provider)
      if (args.isMounted() && args.isCurrentScope()) {
        args.applyRemoteUsageSnapshot(scopeEnvironmentId, provider, snapshot.rateLimits)
      }
      return
    }
    const target: RateLimitRuntimeTarget = {
      runtime: accountRuntime.runtime,
      wslDistro: accountRuntime.wslDistro ?? null
    }
    const store = useAppStore.getState()
    const liveTarget =
      provider === 'claude' ? store.rateLimits.claudeTarget : store.rateLimits.codexTarget
    // Only refresh the desktop's live target directly; otherwise read without retargeting desktop polling.
    const activeRefresh = isSameRateLimitTarget(liveTarget, target)
      ? provider === 'claude'
        ? store.refreshClaudeRateLimitsForTarget(target)
        : store.refreshCodexRateLimitsForTarget(target)
      : window.api.rateLimits.readUsageForRuntimeTarget(target, [provider], true).then((read) => {
          const stamped = stampTargetUsageReading(read?.[provider], target)
          if (stamped && args.isMounted() && args.isCurrentScope()) {
            args.applyLocalTargetUsage(provider, stamped)
          }
        })
    const inactiveRefresh =
      provider === 'claude'
        ? store.fetchInactiveClaudeAccountUsage(false, true)
        : store.fetchInactiveCodexAccountUsage(true)
    await Promise.allSettled([activeRefresh, inactiveRefresh])
  } catch {
    // Errors keep the last good reading; the host stream or store publishes any failure state.
  } finally {
    args.onSettled()
  }
}

export function useAccountsPaneUsageActions(
  model: AccountsPaneSectionModel,
  context: {
    wslHostDistro: string | null
    codexSectionShown: boolean
    roster: RosterState
  }
): {
  usageActions: AccountsPaneUsageActions
  codexResetDialogProps: ComponentProps<typeof CodexResetConfirmation>
} {
  const { wslHostDistro, codexSectionShown, roster } = context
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
  const refreshScopeKey = `${accountOwnerKey}:${accountRuntime.runtime}:${accountRuntime.wslDistro?.toLowerCase() ?? ''}`
  const currentScopeKeyRef = useRef(refreshScopeKey)
  const [refreshing, setRefreshing] = useState<{ claude: boolean; codex: boolean }>({
    claude: false,
    codex: false
  })
  const [activeResetTarget, setActiveResetTarget] = useState<{
    scopeKey: string
    accountId: string
  } | null>(null)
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
    currentScopeKeyRef.current = refreshScopeKey
    setRefreshing({
      claude: inFlightRef.current.claude.has(refreshScopeKey),
      codex: inFlightRef.current.codex.has(refreshScopeKey)
    })
  }, [refreshScopeKey])

  const refreshProvider = (provider: 'claude' | 'codex'): void => {
    const activeSet = inFlightRef.current[provider]
    if (activeSet.has(refreshScopeKey) || accountRuntimeUnavailable) {
      return
    }
    const scopeAtStart = refreshScopeKey
    activeSet.add(scopeAtStart)
    setRefreshing((current) => ({ ...current, [provider]: true }))
    void executeProviderUsageRefresh({
      provider,
      isRemoteAccountScope,
      scopeEnvironmentId,
      accountRuntime,
      applyRemoteUsageSnapshot: roster.applyRemoteUsageSnapshot,
      applyLocalTargetUsage: roster.applyLocalTargetUsage,
      isCurrentScope: () => currentScopeKeyRef.current === scopeAtStart,
      isMounted: () => mountedRef.current,
      onSettled: () => {
        activeSet.delete(scopeAtStart)
        if (mountedRef.current && currentScopeKeyRef.current === scopeAtStart) {
          setRefreshing((current) => ({ ...current, [provider]: activeSet.has(scopeAtStart) }))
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

  useEffect(() => {
    if (!codexReset.isRedeemingReset && !codexReset.resetConfirmOpen && !codexReset.resetFailed) {
      setActiveResetTarget(null)
    }
  }, [codexReset.isRedeemingReset, codexReset.resetConfirmOpen, codexReset.resetFailed])

  const resetAccountId = isRemoteAccountScope
    ? codexReset.confirmedResetAccountId
    : activeResetTarget?.scopeKey === refreshScopeKey
      ? activeResetTarget.accountId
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
        redeemingAccountId:
          activeResetTarget?.scopeKey === refreshScopeKey ? activeResetTarget.accountId : null,
        failed: codexReset.resetFailed,
        onReset: (accountId: string) => {
          setActiveResetTarget({ scopeKey: refreshScopeKey, accountId })
          codexReset.handleResetMenuSelect()
        }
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
