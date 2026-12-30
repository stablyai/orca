import type { PreloadApi } from '../../../../../preload/api-types'
import type { ExplicitUsageRefreshProvider } from '../../../../../shared/rpc-contract/accounts/accounts-params'
import type {
  RateLimitState,
  RuntimeTargetUsageProvider
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import {
  applyAccountUsageUpdates,
  readAccountUsageDelta,
  readAccountsRosterRevision
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import {
  normalizeOmittedCodebuddySlot,
  withCodebuddyStateFallback,
  type ProviderAccountsSnapshot
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { RuntimeRpcCallError } from '../../../runtime/rpc/calls/runtime-rpc-result'
import {
  getClientForEnvironment,
  requireActiveEnvironmentOrNull
} from '../../runtime/client/web-runtime-session'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// Paired server accounts snapshots already carry usage; share that stream instead of polling providers here.

const ACCOUNTS_REFRESH_TIMEOUT_MS = 30_000
const RESUBSCRIBE_DELAY_MS = 5_000

export async function fetchAccountsSnapshot(
  refreshUsage: boolean,
  refreshProvider?: ExplicitUsageRefreshProvider,
  displayedAccounts?: readonly RuntimeTargetUsageProvider[]
): Promise<ProviderAccountsSnapshot> {
  // Older hosts predate CodeBuddy and answer accounts.list without it; read their slot as unavailable.
  const snapshot = await callRuntimeResult<RpcResultByMethod['accounts.list']>(
    'accounts.list',
    {
      refreshUsage,
      ...(refreshProvider ? { refreshProvider } : {}),
      ...(displayedAccounts?.length ? { displayedAccounts } : {})
    },
    ACCOUNTS_REFRESH_TIMEOUT_MS
  )
  // A null or absent rateLimits must keep the roster usable; usage support is not account support.
  return withCodebuddyStateFallback(snapshot)
}

const listeners = new Set<(state: RateLimitState) => void>()
let stream: { unsubscribe: () => void } | null = null
let streamStarting = false
let streamStartGeneration = 0
let resubscribeTimer: ReturnType<typeof setTimeout> | null = null
let lastState: RateLimitState | null = null
let lastStateEnvironmentKey: string | null = null
let streamEnvironmentKey: string | null = null

function environmentKey(
  environment: ReturnType<typeof requireActiveEnvironmentOrNull>
): string | null {
  return environment
    ? `${environment.id}:${environment.pairingRevision ?? environment.createdAt}`
    : null
}

function activeEnvironmentKey(): string | null {
  return environmentKey(requireActiveEnvironmentOrNull())
}

function resetStateForEnvironment(key: string | null): void {
  if (lastStateEnvironmentKey === key) {
    return
  }
  lastStateEnvironmentKey = key
  lastState = null
  const emptyState = createEmptyRateLimitState()
  for (const listener of listeners) {
    listener(emptyState)
  }
}

function publishRateLimits(
  state: RateLimitState,
  key: string | null = activeEnvironmentKey()
): void {
  lastState = state
  lastStateEnvironmentKey = key
  for (const listener of listeners) {
    listener(state)
  }
}

function readSnapshotRateLimits(result: unknown): RateLimitState | null {
  if (typeof result !== 'object' || result === null || !('snapshot' in result)) {
    return null
  }
  const { snapshot } = result
  if (typeof snapshot !== 'object' || snapshot === null || !('rateLimits' in snapshot)) {
    return null
  }
  return isRateLimitState(snapshot.rateLimits)
    ? normalizeOmittedCodebuddySlot(snapshot.rateLimits)
    : null
}

function isRateLimitState(value: unknown): value is RateLimitState {
  return typeof value === 'object' && value !== null && 'claude' in value && 'codex' in value
}

function scheduleResubscribe(): void {
  stream = null
  if (resubscribeTimer || listeners.size === 0) {
    return
  }
  resubscribeTimer = setTimeout(() => {
    resubscribeTimer = null
    startStream()
  }, RESUBSCRIBE_DELAY_MS)
}

function startStream(): void {
  const environment = requireActiveEnvironmentOrNull()
  if (!environment) {
    scheduleResubscribe()
    return
  }
  const key = environmentKey(environment)
  if (stream && streamEnvironmentKey !== key) {
    stopStream()
  }
  if (stream || streamStarting || listeners.size === 0) {
    return
  }
  resetStateForEnvironment(key)
  streamEnvironmentKey = key
  const generation = ++streamStartGeneration
  streamStarting = true
  let handle: { unsubscribe: () => void } | null = null
  let streamState: RateLimitState | null = null
  let rosterRevision: number | undefined
  // Start in the promise chain: disconnected getClientForEnvironment throws synchronously, but streamStarting must reset for resubscribe.
  void Promise.resolve()
    .then(() =>
      getClientForEnvironment(environment).subscribe('accounts.subscribe', null, {
        onResponse: (response) => {
          if (!response.ok || activeEnvironmentKey() !== key) {
            return
          }
          const delta = readAccountUsageDelta(response.result)
          if (delta) {
            if (streamState && delta.rosterRevision === rosterRevision) {
              streamState = applyAccountUsageUpdates(streamState, delta.updates)
              publishRateLimits(streamState)
            }
            return
          }
          const state = readSnapshotRateLimits(response.result)
          // Why: a server whose snapshot predates usage publishes nothing, not empty bars.
          if (state) {
            streamState = state
            rosterRevision = readAccountsRosterRevision(response.result)
            publishRateLimits(state, key)
          }
        },
        onError: () => {
          if (stream === handle) {
            scheduleResubscribe()
          }
        },
        onClose: () => {
          if (stream === handle) {
            scheduleResubscribe()
          }
        }
      })
    )
    .then((subscription) => {
      if (generation !== streamStartGeneration || activeEnvironmentKey() !== key) {
        subscription.unsubscribe()
        if (generation === streamStartGeneration && listeners.size > 0) {
          scheduleResubscribe()
        }
        return
      }
      handle = subscription
      stream = subscription
      if (listeners.size === 0) {
        stopStream()
      }
    })
    .catch(() => {
      if (generation === streamStartGeneration) {
        scheduleResubscribe()
      }
    })
    .finally(() => {
      if (generation === streamStartGeneration) {
        streamStarting = false
      }
    })
}

function stopStream(): void {
  streamStartGeneration += 1
  streamStarting = false
  if (resubscribeTimer) {
    clearTimeout(resubscribeTimer)
    resubscribeTimer = null
  }
  const current = stream
  stream = null
  streamEnvironmentKey = null
  current?.unsubscribe()
}

export function notifyRateLimitsEnvironmentChanged(
  key: string | null = activeEnvironmentKey()
): void {
  resetStateForEnvironment(key)
  if (streamEnvironmentKey !== key) {
    stopStream()
  }
  if (key === null) {
    if (listeners.size > 0) {
      scheduleResubscribe()
    }
    return
  }
  startStream()
}

async function readRateLimits(
  refreshUsage: boolean,
  refreshProvider?: ExplicitUsageRefreshProvider,
  displayedAccounts?: readonly RuntimeTargetUsageProvider[]
): Promise<RateLimitState> {
  const requestEnvironmentKey = activeEnvironmentKey()
  resetStateForEnvironment(requestEnvironmentKey)
  try {
    let snapshot: ProviderAccountsSnapshot
    try {
      snapshot = await fetchAccountsSnapshot(refreshUsage, refreshProvider, displayedAccounts)
    } catch (error) {
      // Older servers without the new refreshProvider enum value reject with invalid_argument; fall back once.
      if (
        refreshProvider &&
        error instanceof RuntimeRpcCallError &&
        error.code === 'invalid_argument'
      ) {
        snapshot = await fetchAccountsSnapshot(refreshUsage, undefined, displayedAccounts)
      } else {
        throw error
      }
    }
    if (snapshot.rateLimits && activeEnvironmentKey() === requestEnvironmentKey) {
      publishRateLimits(snapshot.rateLimits, requestEnvironmentKey)
      return snapshot.rateLimits
    }
  } catch {
    // Why: a slow or unreachable server must not blank bars the stream already filled.
  }
  resetStateForEnvironment(activeEnvironmentKey())
  return lastState ?? createEmptyRateLimitState()
}

let pendingRefresh: { environmentKey: string | null; promise: Promise<RateLimitState> } | null =
  null
let pendingClaudeRefresh: {
  environmentKey: string | null
  promise: Promise<RateLimitState>
} | null = null

// Share forced refresh slots; Accounts fires concurrent requests that wait for server provider fetches.
function refreshRateLimits(
  displayedAccounts?: readonly RuntimeTargetUsageProvider[]
): Promise<RateLimitState> {
  // The paired contract validates displayedAccounts to claude/codex, so a displayed CodeBuddy
  // retries through its own refreshProvider request instead of the shared list.
  if (displayedAccounts?.includes('codebuddy')) {
    const sharedList = displayedAccounts.filter((provider) => provider !== 'codebuddy')
    const codebuddy = readRateLimits(true, 'codebuddy')
    if (!sharedList.length) {
      return codebuddy
    }
    // Both lanes publish their snapshots; resolve with the latest publication so a shared
    // lane finishing early cannot hand the caller an older state over a newer reading.
    return Promise.all([readRateLimits(true, undefined, sharedList), codebuddy]).then(
      () => lastState ?? createEmptyRateLimitState()
    )
  }
  if (displayedAccounts?.length) {
    return readRateLimits(true, undefined, displayedAccounts)
  }
  const key = activeEnvironmentKey()
  if (!pendingRefresh || pendingRefresh.environmentKey !== key) {
    const promise = readRateLimits(true).finally(() => {
      if (pendingRefresh?.promise === promise) {
        pendingRefresh = null
      }
    })
    pendingRefresh = { environmentKey: key, promise }
  }
  return pendingRefresh.promise
}

function refreshClaudeRateLimits(): Promise<RateLimitState> {
  const key = activeEnvironmentKey()
  if (pendingClaudeRefresh && pendingClaudeRefresh.environmentKey === key) {
    return pendingClaudeRefresh.promise
  }
  const promise = readRateLimits(true, 'claude', ['claude']).finally(() => {
    if (pendingClaudeRefresh?.promise === promise) {
      pendingClaudeRefresh = null
    }
  })
  pendingClaudeRefresh = { environmentKey: key, promise }
  return promise
}

export function createRateLimitsApi(): NonNullable<Partial<PreloadApi>['rateLimits']> {
  const refresh = refreshRateLimits
  // Why: accounts.list({refreshUsage}) also refreshes inactive Codex accounts on the server.
  const refreshInactive = async (): Promise<void> => {
    await refresh()
  }
  return {
    get: () => readRateLimits(false),
    refresh,
    // The server keeps polling while this stream is subscribed.
    refreshOnOwnerReturn: async () => {},
    refreshCodexForTarget: () => refresh(['codex']),
    // Why: redemption is desktop-only; report the safe no-credit outcome with the server's usage.
    consumeCodexResetCredit: async () => ({
      outcome: 'noCredit',
      state: await readRateLimits(false)
    }),
    refreshClaudeForTarget: refreshClaudeRateLimits,
    claudeTargetRefreshIncludesInactive: true,
    fetchInactiveClaudeAccounts: async (): Promise<void> => {
      await refreshClaudeRateLimits()
    },
    fetchInactiveCodexAccounts: refreshInactive,
    // Why: the server's antigravity refresh runs the inactive pass; a menu open must not force a refresh.
    fetchInactiveAntigravityAccounts: async () => {},
    refreshGrok: () => readRateLimits(true, 'grok'),
    refreshKimi: () => readRateLimits(true, 'kimi'),
    refreshCursor: () => readRateLimits(true, 'cursor'),
    refreshCopilot: () => readRateLimits(true, 'copilot'),
    refreshOpenCodeGo: () => readRateLimits(true, 'opencode-go'),
    refreshZcode: () => readRateLimits(true, 'zcode'),
    refreshDeepSeek: () => readRateLimits(true, 'deepseek'),
    refreshCodebuddy: () => readRateLimits(true, 'codebuddy'),
    refreshAntigravity: () => readRateLimits(true, 'antigravity'),
    // Why: the server's snapshot is its own fetch target, never a WSL distro's, so fail closed (#42644).
    readUsageForRuntimeTarget: async () => null,
    readAntigravityUsageForTarget: async () => null,
    onUpdate: (callback) => {
      listeners.add(callback)
      startStream()
      return () => {
        listeners.delete(callback)
        if (listeners.size === 0) {
          stopStream()
        }
      }
    }
  }
}
