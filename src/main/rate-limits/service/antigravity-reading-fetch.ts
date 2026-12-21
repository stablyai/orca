import {
  localAccountRuntimeTargetKey,
  type LocalAccountRuntimeTarget
} from '../../../shared/agent-accounts/local-account-runtime'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  AntigravityAccountUsageRecorder,
  AntigravityRecorderSnapshot
} from '../providers/antigravity/antigravity-account-usage'
import type { BeforeAntigravityUsageResult } from '../providers/antigravity/antigravity-usage-credential-gate'
import { withStrictMacOSProbeRunner } from '../../antigravity/native-macos-credentials'
import { antigravityCredentialSlotOf } from '../../antigravity/native-credential-slot'
import { runProcessSpecOnPosixWorkerStrict } from '../../git/command-runner/process-capture/strict-posix-worker-run'
import { hostShellEnvironment } from '../../runtime/agent-session/environment/structured-agent-shell-environment'

export type AntigravityUsageRefreshOrigin = 'default' | 'usage-menu'
export type AntigravityQueuedFetch = AntigravityFetchOptions & { force: boolean }
export type AntigravityFetchOptions = {
  force?: boolean
  explicitRefresh?: boolean
  allowDisabled?: boolean
  origin?: AntigravityUsageRefreshOrigin
  /** Re-read after a mid-fetch login switch; a second switch waits for the next poll. */
  switchRetry?: boolean
}
export type AntigravitySwitchOptions = {
  outgoingAccountId?: string | null
  awaitFetch?: boolean
  skipFetch?: boolean
  origin?: AntigravityUsageRefreshOrigin
}

export function mergeAntigravityQueuedFetch(
  existing: AntigravityQueuedFetch | null,
  incoming: AntigravityQueuedFetch
): AntigravityQueuedFetch {
  const next = incoming.origin ?? 'default'
  const origin: AntigravityUsageRefreshOrigin =
    !existing || ((existing.origin ?? 'default') === 'usage-menu' && next === 'usage-menu')
      ? next
      : 'default'
  return {
    force: incoming.force || Boolean(existing?.force),
    explicitRefresh: incoming.explicitRefresh || existing?.explicitRefresh,
    ...(existing?.allowDisabled || incoming.allowDisabled ? { allowDisabled: true } : {}),
    ...(incoming.switchRetry ? { switchRetry: true } : {}),
    origin
  }
}

export function runWithAntigravityOriginProbeMode<T>(
  origin: AntigravityUsageRefreshOrigin | undefined,
  target: RateLimitRuntimeTarget,
  operation: () => Promise<T>
): Promise<T> {
  return origin === 'usage-menu' && process.platform === 'darwin' && target.runtime === 'host'
    ? withStrictMacOSProbeRunner(operation)
    : operation()
}

export type AntigravityAccountRead = {
  targetKey: string
  target: RateLimitRuntimeTarget
  signal: AbortSignal
  isStillValid: () => boolean
  accounts?: AntigravityAccountUsage[]
  login: AntigravityRecorderSnapshot['login']
  readDirect?: AntigravityRecorderSnapshot['readDirect']
  recorder: AntigravityAccountUsageRecorder
  /** Snapshot generation at read start; an account removal bumps it. */
  snapshotGen: number
}

export function beforeUsage(
  read: Pick<AntigravityAccountRead, 'readDirect' | 'isStillValid' | 'login' | 'recorder'> | null
) {
  if (!read?.readDirect) {
    return undefined
  }
  const { readDirect, isStillValid } = read
  return async (target: LocalAccountRuntimeTarget): Promise<BeforeAntigravityUsageResult> => {
    if (!isStillValid()) {
      return false
    }
    let direct
    try {
      direct = await readDirect(target)
    } catch {
      return isStillValid()
    }
    if (!isStillValid() || !direct) {
      return false
    }
    read.login = direct.login
    read.recorder = direct.recorder
    return direct.login?.kind === 'credential'
      ? { proceed: true, activeSlot: antigravityCredentialSlotOf(direct.login.credential) }
      : true
  }
}

export async function finishAccountRead(
  read: Pick<AntigravityAccountRead, 'accounts' | 'readDirect' | 'login' | 'recorder'>,
  target: RateLimitRuntimeTarget,
  limits: ProviderRateLimits,
  signal: AbortSignal
) {
  const { accounts, login, readDirect, recorder } = read
  const mustVerify =
    target.runtime === 'wsl' &&
    readDirect !== undefined &&
    (login !== null || limits.status === 'ok')
  let finish: Awaited<ReturnType<AntigravityAccountUsageRecorder['finish']>> = null
  try {
    finish = login ? await recorder.finish(target, login, limits, signal) : null
  } catch (error) {
    if (!mustVerify) {
      throw error
    }
  }
  return finish ?? (mustVerify ? { switched: true, account: null, accounts: accounts ?? [] } : null)
}

/** Best-effort outgoing cache seed followed by a quiet snapshot read during an account switch. */
export async function seedAndReadAntigravitySwitchSnapshot(options: {
  recorder: AntigravityAccountUsageRecorder
  target: RateLimitRuntimeTarget
  outgoingId: string | null
  previous: ProviderRateLimits | null
  stillOwnsTarget: () => boolean
}): Promise<AntigravityAccountUsage[] | null> {
  const { recorder, target, outgoingId, previous, stillOwnsTarget } = options
  if (
    outgoingId &&
    previous?.status === 'ok' &&
    previous.usageMetadata?.account?.id === outgoingId
  ) {
    try {
      await recorder.seedCachedUsage(target, outgoingId, previous)
    } catch {
      // Caching is best-effort; still refresh for the new account.
    }
  }
  if (!stillOwnsTarget()) {
    return null
  }
  try {
    const snapshot = await recorder.readSnapshot(target)
    return stillOwnsTarget() ? snapshot.accounts : null
  } catch {
    return null
  }
}

export function sameAntigravityAccountList(
  left: readonly AntigravityAccountUsage[],
  right: readonly AntigravityAccountUsage[]
): boolean {
  if (left.length !== right.length) {
    return false
  }
  return left.every((entry, index) => {
    const other = right[index]
    return (
      entry.accountId === other.accountId &&
      entry.email === other.email &&
      entry.displayName === other.displayName &&
      entry.active === other.active &&
      entry.selected === other.selected &&
      Boolean(entry.needsReauth) === Boolean(other.needsReauth) &&
      entry.rateLimits?.updatedAt === other.rateLimits?.updatedAt &&
      entry.rateLimits?.status === other.rateLimits?.status
    )
  })
}

export function stampAttributedAntigravityReading(
  limits: ProviderRateLimits,
  target: RateLimitRuntimeTarget,
  account: { id: string | null; email: string | null }
): ProviderRateLimits {
  const baseProvenance =
    limits.usageMetadata?.authProvenance ?? localAccountRuntimeTargetKey(target)
  const authProvenance = account.id
    ? `${baseProvenance}:account:${account.id}`
    : account.email
      ? `${baseProvenance}:email:${account.email}`
      : baseProvenance
  return {
    ...limits,
    usageMetadata: {
      ...limits.usageMetadata,
      authProvenance,
      account,
      ...(account.id
        ? {
            readingAccount: {
              accountId: account.id,
              runtime: target.runtime,
              wslDistro: target.wslDistro
            }
          }
        : {})
    }
  }
}

export function fetchAntigravityReadingForTarget(options: {
  beforeUsage?: (target: LocalAccountRuntimeTarget) => Promise<BeforeAntigravityUsageResult>
  signal: AbortSignal
  target: LocalAccountRuntimeTarget
  targetKey: string
  networkProxySettings?: NetworkProxySettings
  refreshProxy?: boolean
  explicitRefresh?: boolean
  isStillValid: () => boolean
  origin?: AntigravityUsageRefreshOrigin
}): Promise<ProviderRateLimits | null> {
  const reducedDarwinHost =
    options.origin === 'usage-menu' &&
    options.target.runtime === 'host' &&
    process.platform === 'darwin'
  return import('../providers/antigravity/antigravity-usage-fetcher')
    .then(({ fetchAntigravityRateLimits }) =>
      options.isStillValid()
        ? fetchAntigravityRateLimits({
            signal: options.signal,
            beforeUsage: options.beforeUsage,
            target: options.target,
            networkProxySettings: options.networkProxySettings,
            refreshProxy: options.refreshProxy,
            explicitRefresh: options.explicitRefresh,
            ...(reducedDarwinHost
              ? {
                  resolveEnvironment: () => hostShellEnvironment(true),
                  runCommand: runProcessSpecOnPosixWorkerStrict
                }
              : {})
          })
        : null
    )
    .catch((err): ProviderRateLimits => ({
      provider: 'antigravity',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: err instanceof Error ? err.message : 'Unknown error',
      status: 'error',
      usageMetadata: { authProvenance: options.targetKey }
    }))
}

export function activeAntigravityAccountId(
  reading: ProviderRateLimits | null | undefined,
  accounts: readonly AntigravityAccountUsage[]
): string | null {
  return reading?.usageMetadata?.account?.id ?? accounts.find((a) => a.active)?.accountId ?? null
}

/** Reads either metadata-only account rows (when supported and login isn't needed) or a full snapshot. */
export async function readAntigravitySyncSnapshot(
  recorder: AntigravityAccountUsageRecorder,
  target: RateLimitRuntimeTarget,
  options?: {
    refreshIfActiveChanged?: boolean
    origin?: AntigravityUsageRefreshOrigin
    accountListOnly?: boolean
  }
): Promise<Pick<AntigravityRecorderSnapshot, 'accounts' | 'login'>> {
  const useListOnly = Boolean(
    (options?.accountListOnly || !options?.refreshIfActiveChanged) &&
    recorder.readAccountListSnapshot
  )
  if (useListOnly) {
    const accounts = await runWithAntigravityOriginProbeMode(options?.origin, target, () =>
      recorder.readAccountListSnapshot!(target)
    )
    return { accounts, login: null }
  }
  return runWithAntigravityOriginProbeMode(options?.origin, target, () =>
    recorder.readSnapshot(target)
  )
}

/** Preserve signed-out provenance across switch refreshes so remote hosts do not flicker hidden. */
export function withSwitchProvenance(
  pending: ProviderRateLimits,
  previous: ProviderRateLimits | null | undefined
): ProviderRateLimits {
  return previous?.usageMetadata?.failureKind === 'missing-credentials'
    ? { ...pending, usageMetadata: { failureKind: 'missing-credentials' } }
    : pending
}
