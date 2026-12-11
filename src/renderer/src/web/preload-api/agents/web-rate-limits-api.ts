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
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { RuntimeRpcCallError } from '../../../runtime/rpc/calls/runtime-rpc-result'
import {
  getClientForEnvironment,
  requireActiveEnvironmentOrNull
} from '../../runtime/client/web-runtime-session'

// Paired server accounts snapshots already carry usage; share that stream instead of polling providers here.

const ACCOUNTS_REFRESH_TIMEOUT_MS = 30_000
const MUSE_PROBE_REFRESH_TIMEOUT_MS = 120_000
const RESUBSCRIBE_DELAY_MS = 5_000

export function fetchAccountsSnapshot(
  refreshUsage: boolean,
  refreshProvider?: ExplicitUsageRefreshProvider,
  displayedAccounts?: readonly RuntimeTargetUsageProvider[],
  allowMuseQuotaProbe?: boolean
): Promise<ProviderAccountsSnapshot> {
  return callRuntimeResult<ProviderAccountsSnapshot>(
    'accounts.list',
    {
      refreshUsage,
      ...(refreshProvider ? { refreshProvider } : {}),
      ...(displayedAccounts?.length ? { displayedAccounts } : {}),
      ...(allowMuseQuotaProbe ? { allowMuseQuotaProbe: true } : {})
    },
    allowMuseQuotaProbe || refreshProvider === 'muse' || (refreshUsage && !refreshProvider)
      ? MUSE_PROBE_REFRESH_TIMEOUT_MS
      : ACCOUNTS_REFRESH_TIMEOUT_MS
  )
}

const listeners = new Set<(state: RateLimitState) => void>()
let stream: { unsubscribe: () => void } | null = null
let streamStarting = false
let resubscribeTimer: ReturnType<typeof setTimeout> | null = null
let lastState: RateLimitState | null = null

function publishRateLimits(state: RateLimitState): void {
  lastState = state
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
  return isRateLimitState(snapshot.rateLimits) ? snapshot.rateLimits : null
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
  if (stream || streamStarting || listeners.size === 0) {
    return
  }
  const environment = requireActiveEnvironmentOrNull()
  if (!environment) {
    scheduleResubscribe()
    return
  }
  streamStarting = true
  let handle: { unsubscribe: () => void } | null = null
  let streamState: RateLimitState | null = null
  let rosterRevision: number | undefined
  // Start in the promise chain: disconnected getClientForEnvironment throws synchronously, but streamStarting must reset for resubscribe.
  void Promise.resolve()
    .then(() =>
      getClientForEnvironment(environment).subscribe('accounts.subscribe', null, {
        onResponse: (response) => {
          if (!response.ok) {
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
            publishRateLimits(state)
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
      handle = subscription
      stream = subscription
      if (listeners.size === 0) {
        stopStream()
      }
    })
    .catch(() => scheduleResubscribe())
    .finally(() => {
      streamStarting = false
    })
}

function stopStream(): void {
  if (resubscribeTimer) {
    clearTimeout(resubscribeTimer)
    resubscribeTimer = null
  }
  const current = stream
  stream = null
  current?.unsubscribe()
}

async function readRateLimits(
  refreshUsage: boolean,
  refreshProvider?: ExplicitUsageRefreshProvider,
  displayedAccounts?: readonly RuntimeTargetUsageProvider[],
  allowMuseQuotaProbe?: boolean
): Promise<RateLimitState> {
  try {
    let snapshot: ProviderAccountsSnapshot
    try {
      snapshot = await fetchAccountsSnapshot(
        refreshUsage,
        refreshProvider,
        displayedAccounts,
        allowMuseQuotaProbe
      )
    } catch (error) {
      // Older servers without the new refreshProvider enum value reject with invalid_argument; fall back once.
      if (
        refreshProvider &&
        refreshProvider !== 'muse' &&
        error instanceof RuntimeRpcCallError &&
        error.code === 'invalid_argument'
      ) {
        snapshot = await fetchAccountsSnapshot(refreshUsage, undefined, displayedAccounts)
      } else {
        throw error
      }
    }
    if (snapshot.rateLimits) {
      publishRateLimits(snapshot.rateLimits)
      return snapshot.rateLimits
    }
  } catch (error) {
    if (refreshProvider === 'muse') {
      throw error
    }
    // Why: a slow or unreachable server must not blank bars the stream already filled.
  }
  return lastState ?? createEmptyRateLimitState()
}

let pendingRefresh: Promise<RateLimitState> | null = null

// Share forced refresh slots; Accounts fires concurrent requests that wait for server provider fetches.
function refreshRateLimits(
  displayedAccounts?: readonly RuntimeTargetUsageProvider[]
): Promise<RateLimitState> {
  if (displayedAccounts?.length) {
    return readRateLimits(true, undefined, displayedAccounts)
  }
  pendingRefresh ??= readRateLimits(true).finally(() => {
    pendingRefresh = null
  })
  return pendingRefresh
}

export function createRateLimitsApi(): NonNullable<Partial<PreloadApi>['rateLimits']> {
  const refresh = refreshRateLimits
  // Why: accounts.list({refreshUsage}) also refreshes inactive accounts on the server.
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
    useClaudeResetGrant: async () => ({
      outcome: 'ineligible',
      state: await readRateLimits(false)
    }),
    refreshClaudeForTarget: () => refresh(['claude']),
    fetchInactiveClaudeAccounts: refreshInactive,
    fetchInactiveCodexAccounts: refreshInactive,
    // Why: the server's antigravity refresh runs the inactive pass; a menu open must not force a refresh.
    fetchInactiveAntigravityAccounts: async () => {},
    refreshGrok: () => readRateLimits(true, 'grok'),
    refreshKimi: () => readRateLimits(true, 'kimi'),
    refreshCursor: () => readRateLimits(true, 'cursor'),
    refreshCopilot: () => readRateLimits(true, 'copilot'),
    refreshOpenCodeGo: () => readRateLimits(true, 'opencode-go'),
    refreshZcode: () => readRateLimits(true, 'zcode'),
    refreshMuse: (options?: { allowProbe?: boolean }) =>
      readRateLimits(true, 'muse', undefined, options?.allowProbe === true),
    refreshDeepSeek: () => readRateLimits(true, 'deepseek'),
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
