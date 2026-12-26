import { type ComponentProps, useEffect, useRef, useState } from 'react'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getProviderAccountsOwnerKey,
  type ProviderAccountsSnapshot
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { RateLimitRuntimeTarget } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { useAppStore } from '../../../store/index'
import type { LocalAccountRuntime } from '../../../lib/provider-accounts/account-runtime-label'
import type { CodexResetConfirmation } from '../../status-bar/accounts/CodexResetCredits'
import { matchesSettingsSearch } from '../search/settings-search'
import { getAccountsClaudeSearchEntries, hasUsableWslAccounts } from './accounts-claude-search'
import { getAccountsCodexSearchEntries } from './accounts-search'
import type { AccountsPaneSectionModel, AccountsPaneUsageActions } from './accounts-pane-types'
import { useAccountsPaneResetActions } from './use-accounts-pane-reset-actions'
import {
  isSameRateLimitTarget,
  stampTargetUsageReading,
  type useAccountsPaneRoster
} from './use-accounts-pane-roster'

const REMOTE_USAGE_REFRESH_TIMEOUT_MS = 30_000

type RosterState = ReturnType<typeof useAccountsPaneRoster>

async function requestRemoteProviderUsage(
  environmentId: string,
  provider: 'claude' | 'codex'
): Promise<ProviderAccountsSnapshot> {
  const send = (withProvider: boolean) =>
    callRuntimeRpc(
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
  onClaudeRefreshed: (loginWorks: boolean) => void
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
      if (provider === 'claude') {
        args.onClaudeRefreshed(snapshot.rateLimits?.claude?.status === 'ok')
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
    const isLiveTarget = isSameRateLimitTarget(liveTarget, target)
    // Only refresh the desktop's live target directly; otherwise read without retargeting desktop polling.
    const activeRefresh = isLiveTarget
      ? (provider === 'claude'
          ? store.refreshClaudeRateLimitsForTarget(target)
          : store.refreshCodexRateLimitsForTarget(target)
        ).then(() => useAppStore.getState().rateLimits[provider])
      : window.api.rateLimits.readUsageForRuntimeTarget(target, [provider], true).then((read) => {
          const stamped = stampTargetUsageReading(read?.[provider], target)
          if (stamped && args.isMounted() && args.isCurrentScope()) {
            args.applyLocalTargetUsage(provider, stamped)
          }
          return stamped
        })
    if (provider === 'claude') {
      const [active] = await Promise.allSettled([activeRefresh])
      args.onClaudeRefreshed(active.status === 'fulfilled' && active.value?.status === 'ok')
      if (!(isLiveTarget && window.api.rateLimits.claudeTargetRefreshIncludesInactive)) {
        await Promise.allSettled([store.fetchInactiveClaudeAccountUsage(false, true)])
      }
    } else {
      await Promise.allSettled([activeRefresh, store.fetchInactiveCodexAccountUsage(true)])
    }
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
    roster: RosterState
  }
): {
  usageActions: AccountsPaneUsageActions
  resetDialogProps: ComponentProps<typeof CodexResetConfirmation>
} {
  const { wslHostDistro, roster } = context
  const claudeSectionShown = matchesSettingsSearch(
    model.searchQuery,
    getAccountsClaudeSearchEntries(
      hasUsableWslAccounts({ ...model, shownWslDistro: model.accountRuntime.wslDistro })
    )
  )
  const codexSectionShown = matchesSettingsSearch(
    model.searchQuery,
    getAccountsCodexSearchEntries()
  )
  const accountOwnerKey = getProviderAccountsOwnerKey(model.accountOwner)
  const scopeEnvironmentId = runtimeTargetEnvironmentId(model.accountOwner)
  const { isRemoteAccountScope, accountRuntime, accountRuntimeUnavailable } = model
  const refreshScopeKey = `${accountOwnerKey}:${accountRuntime.runtime}:${accountRuntime.wslDistro?.toLowerCase() ?? ''}`
  const currentScopeKeyRef = useRef(refreshScopeKey)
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
      onClaudeRefreshed: (loginWorks) => {
        // Local macOS and Linux owners report no platform.
        const ownerPlatform =
          model.accountVisibilityOptions.ownerPlatform ??
          (isRemoteAccountScope ? null : getRendererAppPlatform())
        if (
          mountedRef.current &&
          currentScopeKeyRef.current === scopeAtStart &&
          model.claudeAccounts.systemDefaultNeedsSignIn &&
          // macOS drops the roster's warning on a timer, signed in or not; other hosts check the login file.
          (loginWorks || ownerPlatform !== 'darwin')
        ) {
          roster.reloadRoster()
        }
      },
      onSettled: () => {
        activeSet.delete(scopeAtStart)
        if (mountedRef.current && currentScopeKeyRef.current === scopeAtStart) {
          setRefreshing((current) => ({ ...current, [provider]: activeSet.has(scopeAtStart) }))
        }
      }
    })
  }

  const { claudeReset, codexReset, resetDialogProps } = useAccountsPaneResetActions(model, {
    scopeEnvironmentId,
    refreshScopeKey,
    wslHostDistro,
    claudeSectionShown,
    codexSectionShown,
    roster
  })

  return {
    usageActions: {
      refreshingClaude: refreshing.claude,
      refreshingCodex: refreshing.codex,
      refreshClaude: () => refreshProvider('claude'),
      refreshCodex: () => refreshProvider('codex'),
      claudeReset,
      codexReset
    },
    resetDialogProps
  }
}
