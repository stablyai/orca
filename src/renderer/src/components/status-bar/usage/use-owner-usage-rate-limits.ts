import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { visibleAccountHostId } from '@/lib/workspace/ownership/visible-account-surface'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS } from '#shared/agent-accounts/automatic-switch-providers'
import type { AutomaticSwitchPreferences } from '#shared/settings/automatic-account-switching'
import type { PausedAccounts } from '#shared/settings/paused-accounts'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import {
  applyOwnerAccountsSnapshot,
  currentOwnerAccountsStream,
  indexPausedAccounts,
  readOwnerAccounts,
  subscribeOwnerAccounts,
  type PausedAccountLookup
} from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import { useActiveAccountOwner } from '@/runtime/provider-accounts/ownership/use-active-account-owner'
import type { AccountOwner } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type {
  ProviderRateLimits,
  RateLimitState,
  RuntimeTargetUsageProvider
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { ExplicitUsageRefreshProvider } from '#shared/rpc-contract/accounts/accounts-params'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStore } from '../../../store/index'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import {
  isOwnerReturnToLocal,
  pendingFirstReadings,
  resolveOwnerUsageRateLimits,
  USAGE_PROVIDERS,
  type OwnerUsageState
} from './owner-usage-rate-limits'
import {
  getCodexStatusActiveId,
  scopeCodexAuthFailure
} from '../accounts/status-bar-codex-accounts'
import { useWslOwnerUsage } from './use-wsl-owner-usage'
import { canRefreshProviderUsage } from './usage-row-actions'

// Why: accounts.list({refreshUsage}) waits for the host's provider fetches.
const REMOTE_USAGE_REFRESH_TIMEOUT_MS = 30_000
const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

const EXPANDED_REMOTE_PROVIDERS = new Set<ExplicitUsageRefreshProvider>([
  'claude',
  'codex',
  'antigravity',
  'kimi'
])

async function requestRemoteAccountsRefresh(
  ownerId: string,
  displayedAccounts?: readonly RuntimeTargetUsageProvider[],
  explicitProvider?: ExplicitUsageRefreshProvider,
  fallbackToBroad = true
): Promise<ProviderAccountsSnapshot> {
  const send = (provider?: ExplicitUsageRefreshProvider) =>
    callRuntimeRpc<RpcResultByMethod['accounts.list']>(
      { kind: 'environment', environmentId: ownerId },
      'accounts.list',
      {
        // Hosts that strip an unsupported provider must not run a second broad refresh.
        refreshUsage: !provider || fallbackToBroad,
        ...(provider ? { refreshProvider: provider } : {}),
        ...(displayedAccounts?.length ? { displayedAccounts } : {})
      },
      { timeoutMs: REMOTE_USAGE_REFRESH_TIMEOUT_MS }
    )
  try {
    return await send(explicitProvider)
  } catch (error) {
    // Older remote hosts only accept the prior 6 refreshProvider enum values; fall back on invalid_argument.
    if (
      fallbackToBroad &&
      explicitProvider &&
      EXPANDED_REMOTE_PROVIDERS.has(explicitProvider) &&
      hasRuntimeRpcErrorCode(error, 'invalid_argument')
    ) {
      return await send(undefined)
    }
    throw error
  }
}

/** A remote host (SSH-managed server or paired Orca) that owns the shown usage. */
export type RemoteUsageOwner = {
  environmentId: string | null
  /** Set when this desktop stands in for a WSL host's distro, whose accounts it manages. */
  wslDistro?: string
  label: string
}

/** The Settings host that owns the shown usage, so its accounts open beside the bar's numbers. */
export function getUsageOwnerHostScope(
  remoteOwner: RemoteUsageOwner | null
): RuntimeClientTarget | null {
  return remoteOwner
    ? remoteOwner.environmentId
      ? { kind: 'environment', environmentId: remoteOwner.environmentId }
      : // Why: this desktop manages a WSL host's distro accounts, so its Settings own them.
        remoteOwner.wslDistro
        ? LOCAL_TARGET
        : null
    : LOCAL_TARGET
}

export type OwnerUsageRateLimits = {
  /** Whose accounts the shown usage belongs to; account switchers list this owner's accounts. */
  owner: AccountOwner | null
  rateLimits: RateLimitState
  accounts: ProviderAccountsSnapshot | null
  pausedAccounts?: PausedAccountLookup
  /** Null when this device owns the shown usage. */
  remoteOwner: RemoteUsageOwner | null
  /** True when the remote owner cannot currently be reached. */
  remoteUnreachable?: boolean
  accountsManagedByDesktop?: boolean
  /** Providers this owner has not read yet; a failure to reach it ends the wait. */
  pendingProviders?: readonly ProviderRateLimits['provider'][]
  /** Forces the owning host to re-read usage; null when this device owns it. */
  refreshRemote:
    | ((
        displayedAccounts?: readonly RuntimeTargetUsageProvider[],
        refreshProvider?: ProviderRateLimits['provider'],
        options?: { fallbackToBroad?: boolean }
      ) => Promise<ProviderAccountsSnapshot | null> | Promise<void>)
    | null
}

/** Read provider usage from the focused workspace’s account owner (or a picked machine's), including that host’s own remote snapshot. */
export function useOwnerUsageRateLimits(
  local: RateLimitState,
  overrideHostId: ExecutionHostId | null = null
): OwnerUsageRateLimits {
  // Why: route by the focused workspace's owner, never by the Active Server setting.
  const owner = useActiveAccountOwner(LOCAL_TARGET, overrideHostId)
  const visibleHostLabel = useAppStore((s) => {
    const host = overrideHostId ?? visibleAccountHostId(s)
    return host ? selectExecutionHostDisplayLabel(s, host) : null
  })
  const previousOwner = useRef(owner)

  useEffect(() => {
    const returnedToLocal = isOwnerReturnToLocal(previousOwner.current, owner)
    previousOwner.current = owner
    if (returnedToLocal) {
      void window.api.rateLimits
        .refreshOnOwnerReturn()
        .catch((error) => console.warn('[usage] owner-return refresh failed', error))
    }
  }, [owner])

  return useAccountOwnerUsage(owner, local, visibleHostLabel)
}

/** Accounts of a provider that doesn't switch automatically carry no pause sign. */
function switchingPausedAccounts(
  paused: PausedAccounts,
  choices: AutomaticSwitchPreferences['automaticAccountSwitchingByProvider']
): PausedAccounts {
  const shown = { ...paused }
  for (const provider of AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS) {
    if (choices?.[provider] === false) {
      delete shown[provider]
    }
  }
  return shown
}

export type AccountOwnerUsageOptions = {
  includeAntigravity?: boolean
}

/** One owner's usage: this device's store, a host's accounts stream, or a WSL host's distro read; null shows unavailable. */
export function useAccountOwnerUsage(
  owner: AccountOwner | null,
  local: RateLimitState,
  hostLabel: string | null = null,
  options?: AccountOwnerUsageOptions
): OwnerUsageRateLimits {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const wslDistro = owner?.wslHostDistro ?? null
  const unavailable = owner === null
  const ownerId = owner && !wslDistro ? runtimeTargetEnvironmentId(owner.target) : null
  const ownerName = useAppStoreKey(
    'runtimeEnvironments',
    (runtimeEnvironments) =>
      runtimeEnvironments.find((environment) => environment.id === ownerId)?.name ?? null
  )
  const subscribe = useCallback(
    (listener: () => void) =>
      ownerId ? subscribeOwnerAccounts(ownerId, listener) : () => undefined,
    [ownerId]
  )
  const read = useCallback(() => (ownerId ? readOwnerAccounts(ownerId) : null), [ownerId])
  const owned = useSyncExternalStore(subscribe, read, read)
  const ownedSnapshot = owned?.snapshot
  const ownedFailure = owned?.failure
  const localPausedAccounts = useAppStoreKeyWhen(
    owner?.target.kind === 'local' && !wslDistro,
    'settings',
    (settings) =>
      settings?.automaticAccountSwitching === true ? settings.pausedAccounts : undefined,
    undefined
  )
  const localChoices = useAppStoreKeyWhen(
    localPausedAccounts !== undefined,
    'settings',
    (settings) => settings?.automaticAccountSwitchingByProvider,
    undefined
  )
  const localPausedLookup = useMemo(
    () =>
      localPausedAccounts
        ? indexPausedAccounts(switchingPausedAccounts(localPausedAccounts, localChoices))
        : undefined,
    [localPausedAccounts, localChoices]
  )

  const refreshRemote = useCallback(
    async (
      displayedAccounts?: readonly RuntimeTargetUsageProvider[],
      refreshProvider?: ProviderRateLimits['provider'],
      options?: { fallbackToBroad?: boolean }
    ) => {
      if (!ownerId) {
        return null
      }
      const startedOn = currentOwnerAccountsStream(ownerId)
      const explicitProvider =
        refreshProvider && canRefreshProviderUsage(refreshProvider) ? refreshProvider : undefined
      try {
        const snapshot = await requestRemoteAccountsRefresh(
          ownerId,
          displayedAccounts,
          explicitProvider,
          options?.fallbackToBroad
        )
        // Keyed by host and stream, so a refresh that outlives an owner switch never becomes current.
        applyOwnerAccountsSnapshot(ownerId, snapshot, startedOn)
        return snapshot
      } catch {
        // Why: a slow forced refresh is not loss of contact; the stream owns reachability.
        return null
      }
    },
    [ownerId]
  )

  const remoteOwner = useMemo<RemoteUsageOwner | null>(
    () =>
      unavailable || ownerId || wslDistro
        ? {
            environmentId: ownerId,
            ...(wslDistro ? { wslDistro } : {}),
            label:
              hostLabel ||
              (wslDistro ? `WSL ${wslDistro}` : null) ||
              ownerName?.trim() ||
              t('auto.components.status.bar.StatusBar.remoteServerLabel', 'Remote server')
          }
        : null,
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() reads the UI language implicitly.
    [ownerId, ownerName, hostLabel, unavailable, wslDistro, languageRevision, t]
  )
  const wsl = useWslOwnerUsage(wslDistro, local, remoteOwner?.label ?? '', options)

  const ownerState = useMemo<OwnerUsageState>(() => {
    if (!remoteOwner) {
      return { kind: 'local' }
    }
    if (unavailable) {
      return {
        kind: 'remote-unverifiable',
        ownerLabel: remoteOwner.label,
        reason: 'unsupported-owner',
        lastKnown: null
      }
    }
    if (wsl.state) {
      return wsl.state
    }
    if (ownedFailure) {
      return {
        kind: 'remote-unverifiable',
        ownerLabel: remoteOwner.label,
        reason: ownedFailure,
        lastKnown: ownedSnapshot?.rateLimits ?? null
      }
    }
    return ownedSnapshot?.rateLimits
      ? { kind: 'remote', ownerLabel: remoteOwner.label, rateLimits: ownedSnapshot.rateLimits }
      : { kind: 'remote-pending' }
  }, [remoteOwner, ownedSnapshot, ownedFailure, unavailable, wsl.state])

  const rateLimits = useMemo(
    () => resolveOwnerUsageRateLimits(local, ownerState, t),
    [local, ownerState, t]
  )
  const pendingProviders = useMemo(() => {
    if (wslDistro) {
      return wsl.pendingProviders
    }
    if (ownerState.kind === 'remote-pending') {
      return USAGE_PROVIDERS
    }
    return ownerState.kind === 'remote-unverifiable'
      ? []
      : pendingFirstReadings(ownerState.kind === 'remote' ? ownerState.rateLimits : local)
  }, [local, ownerState, wsl.pendingProviders, wslDistro])
  const authFailureAccount = rateLimits.codex?.usageMetadata?.authFailureAccount
  const localActiveCodexId = useAppStoreKey('settings', (settings) => {
    if (ownerId || !authFailureAccount || !settings) {
      return null
    }
    return getCodexStatusActiveId(
      {
        activeAccountId: settings.activeCodexManagedAccountId ?? null,
        activeAccountIdsByRuntime: settings.activeCodexManagedAccountIdsByRuntime
      },
      authFailureAccount
    )
  })
  const hostCodexAccounts = ownedSnapshot?.codex
  const scopedRateLimits = useMemo(() => {
    if (!rateLimits.codex || !authFailureAccount) {
      return rateLimits
    }
    const target = rateLimits.codexTarget
    const matchesRuntime =
      authFailureAccount.runtime === target.runtime &&
      (!target.wslDistro ||
        authFailureAccount.wslDistro?.toLowerCase() === target.wslDistro?.toLowerCase())
    const activeAccountId = !ownerId
      ? localActiveCodexId
      : hostCodexAccounts && getCodexStatusActiveId(hostCodexAccounts, authFailureAccount)
    const codex = scopeCodexAuthFailure(
      rateLimits.codex,
      matchesRuntime ? (activeAccountId ?? null) : null
    )
    return codex === rateLimits.codex ? rateLimits : { ...rateLimits, codex }
  }, [authFailureAccount, hostCodexAccounts, localActiveCodexId, ownerId, rateLimits])
  return {
    owner,
    rateLimits: scopedRateLimits,
    accounts: ownerId ? (ownedSnapshot ?? null) : null,
    pausedAccounts: ownerId ? owned?.pausedAccounts : localPausedLookup,
    remoteOwner,
    remoteUnreachable: unavailable || (ownerId !== null && ownedFailure === 'unreachable'),
    accountsManagedByDesktop: ownedFailure === 'accounts-managed-by-desktop',
    pendingProviders,
    refreshRemote: wslDistro ? wsl.refresh : ownerId || unavailable ? refreshRemote : null
  }
}
