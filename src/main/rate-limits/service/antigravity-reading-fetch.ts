import { privateAntigravityAccountsEnabled } from '../../antigravity/accounts/agy-account-selection'
import type { ProfileUsageRead } from '../../antigravity/accounts/native-account-profile'
import {
  localAccountRuntimeTargetKey,
  type LocalAccountRuntimeTarget
} from '#shared/agent-accounts/local-account-runtime'
import {
  antigravityAccountUnconfirmedUsage,
  UNATTRIBUTED_ACCOUNTS_UNREADABLE_SUFFIX
} from '#shared/agent-usage/rate-limits/antigravity-unconfirmed-usage'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type {
  AntigravityAccountUsageRecorder,
  AntigravityRecorderSnapshot
} from '../providers/antigravity/antigravity-account-usage'
import type { BeforeAntigravityUsageResult } from '../providers/antigravity/antigravity-usage-credential-gate'
import { withRefusedAntigravityBucket } from '../providers/antigravity/antigravity-refused-reading'
import type { AntigravityUsageProxySettings } from '../providers/antigravity/antigravity-usage-proxy-env'
import type { AgyQuotaRefusal } from '../../antigravity/accounts/agy-quota-group'
import { AntigravityAccountsUnreadableError } from '../../antigravity/accounts/native-account-usage-reading'
import { withStrictMacOSProbeRunner } from '../../antigravity/credentials/native-macos-credentials'
import { antigravityCredentialSlotOf } from '../../antigravity/credentials/native-credential-slot'
import { runProcessSpecOnPosixWorkerStrict } from '../../git/command-runner/process-capture/strict-posix-worker-run'
import { hostShellEnvironment } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import { track } from '../../telemetry/client'

export type AntigravityUsageRefreshOrigin = 'default' | 'usage-menu'
export type AntigravityQueuedFetch = AntigravityFetchOptions & { force: boolean }
export type AntigravityFetchOptions = {
  force?: boolean
  allowDisabled?: boolean
  origin?: AntigravityUsageRefreshOrigin
  /** Re-read after a mid-fetch login switch; a second switch settles as an error. */
  switchRetry?: boolean
}
export type AntigravitySwitchOptions = {
  outgoingAccountId?: string | null
  awaitFetch?: boolean
  skipFetch?: boolean
  refusal?: AgyQuotaRefusal
  origin?: AntigravityUsageRefreshOrigin
}

export function outgoingAntigravityAccountId(
  options: AntigravitySwitchOptions | undefined,
  previous: ProviderRateLimits | null
): string | null {
  return options?.outgoingAccountId !== undefined
    ? options.outgoingAccountId
    : (previous?.usageMetadata?.account?.id ?? null)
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

export { AntigravityAccountsUnreadableError as Unreadable }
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
  if (read?.login?.profile) {
    return { profile: read.login.profile, recorder: read.recorder }
  }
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
    if (!isStillValid() || !direct || direct.login?.profile) {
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
  signal: AbortSignal,
  savedAccounts?: number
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
    if (!mustVerify && savedAccounts === undefined) {
      throw error
    }
  }
  if (finish || mustVerify) {
    return finish ?? { switched: true, account: null, accounts: accounts ?? [] }
  }
  return savedAccounts !== undefined &&
    limits.status === 'ok' &&
    (savedAccounts > 0 || login !== null)
    ? { switched: true, unconfirmed: true, account: null, accounts: accounts ?? [] }
    : null
}

const trackedUnreadableRuntimes = new Set<'host' | 'wsl'>()

export function unattributedAntigravityReading(
  limits: ProviderRateLimits,
  target: RateLimitRuntimeTarget,
  unreadable: AntigravityAccountsUnreadableError
): ProviderRateLimits {
  const { runtime } = target
  if (!trackedUnreadableRuntimes.has(runtime)) {
    trackedUnreadableRuntimes.add(runtime)
    const outcome = limits.status === 'ok' ? 'ok' : (limits.usageMetadata?.failureKind ?? 'unknown')
    track('antigravity_unreadable_usage_result', { runtime, outcome })
  }
  const key = limits.usageMetadata?.authProvenance ?? localAccountRuntimeTargetKey(target)
  if (unreadable.savedAccounts.loaded) {
    return antigravityAccountUnconfirmedUsage(key)
  }
  return {
    ...limits,
    usageMetadata: {
      ...limits.usageMetadata,
      authProvenance: `${key}${UNATTRIBUTED_ACCOUNTS_UNREADABLE_SUFFIX}`,
      account: { id: null, email: null }
    }
  }
}

export function _resetAntigravityUnreadableUsageTelemetryForTests(): void {
  trackedUnreadableRuntimes.clear()
}

export async function readAntigravitySnapshotDecision(
  target: RateLimitRuntimeTarget,
  targetKey: string,
  readSnapshot: () => Promise<AntigravityRecorderSnapshot | undefined>
) {
  const snapshot =
    (await readSnapshot().catch((error: unknown) =>
      error instanceof AntigravityAccountsUnreadableError &&
      (!error.savedAccounts.loaded || privateAntigravityAccountsEnabled())
        ? error
        : null
    )) ?? null
  if (snapshot instanceof AntigravityAccountsUnreadableError) {
    if (target.runtime === 'host' && privateAntigravityAccountsEnabled()) {
      return { snapshot: null, unconfirmed: await savedLoginFailure(snapshot), unreadable: null }
    }
    return { snapshot: null, unconfirmed: null, unreadable: snapshot }
  }
  const ok =
    snapshot !== null &&
    (snapshot.accounts.length === 0 ||
      snapshot.login !== null ||
      (target.runtime === 'wsl' && snapshot.readDirect !== undefined))
  return {
    snapshot,
    unconfirmed: ok ? null : antigravityAccountUnconfirmedUsage(targetKey),
    unreadable: null
  }
}

/** Best-effort outgoing cache seed followed by a quiet snapshot read during an account switch. */
export async function seedAndReadAntigravitySwitchSnapshot(options: {
  recorder: AntigravityAccountUsageRecorder
  target: RateLimitRuntimeTarget
  outgoingId: string | null
  previous: ProviderRateLimits | null
  refusal?: AgyQuotaRefusal
  stillOwnsTarget: () => boolean
}): Promise<AntigravityAccountUsage[] | null> {
  const { recorder, target, outgoingId, previous, refusal, stillOwnsTarget } = options
  const refused = refusal?.accountId === outgoingId ? refusal : undefined
  const active =
    previous?.status === 'ok' && previous.usageMetadata?.account?.id === outgoingId
      ? previous
      : undefined
  if (outgoingId && (active || refused)) {
    try {
      // Before the first active reading, the refusal still corrects the one saved earlier.
      const reading =
        active ??
        (await recorder.readSnapshot(target)).accounts.find(
          (account) => account.accountId === outgoingId
        )?.rateLimits
      if (reading) {
        await recorder.seedCachedUsage(
          target,
          outgoingId,
          refused ? withRefusedAntigravityBucket(reading, refused) : reading
        )
      }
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
      entry.rateLimits?.updatedAt === other.rateLimits?.updatedAt &&
      entry.rateLimits?.status === other.rateLimits?.status
    )
  })
}

export function stampAttributedAntigravityReading(
  limits: ProviderRateLimits,
  target: RateLimitRuntimeTarget,
  account: { id: string | null; email: string | null } | null
): ProviderRateLimits {
  if (!account) {
    return limits
  }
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
  beforeUsage?: ReturnType<typeof beforeUsage>
  signal: AbortSignal
  target: LocalAccountRuntimeTarget
  targetKey: string
  networkProxySettings?: AntigravityUsageProxySettings
  refreshProxy?: boolean
  isStillValid: () => boolean
  origin?: AntigravityUsageRefreshOrigin
}): Promise<ProviderRateLimits | null> {
  const reducedDarwinHost =
    options.origin === 'usage-menu' &&
    options.target.runtime === 'host' &&
    process.platform === 'darwin'
  const preparation = options.beforeUsage
  if (typeof preparation === 'object') {
    return fetchProfileUsage(options, preparation)
  }
  return import('../providers/antigravity/antigravity-usage-fetcher')
    .then(({ fetchAntigravityRateLimits }) =>
      options.isStillValid()
        ? fetchAntigravityRateLimits({
            signal: options.signal,
            beforeUsage: preparation,
            target: options.target,
            networkProxySettings: options.networkProxySettings,
            refreshProxy: options.refreshProxy,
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

/** Preserve signed-out provenance across switch refreshes so remote hosts do not flicker hidden. */
export function withSwitchProvenance(
  pending: ProviderRateLimits,
  previous: ProviderRateLimits | null | undefined
): ProviderRateLimits {
  return previous?.usageMetadata?.failureKind === 'missing-credentials'
    ? { ...pending, usageMetadata: { failureKind: 'missing-credentials' } }
    : pending
}

async function fetchProfileUsage(
  options: Parameters<typeof fetchAntigravityReadingForTarget>[0],
  { profile, recorder }: { profile: ProfileUsageRead; recorder: AntigravityAccountUsageRecorder }
) {
  const { prepareInactiveRunner } = await import('./service-inactive-antigravity-runner')
  const { fetchInactiveAntigravityAccountUsage, ANTIGRAVITY_MIN_INACTIVE_USAGE_VERSION } =
    await import('../providers/antigravity/antigravity-inactive-account-usage')
  const { antigravityUsageUnavailable: unavailable, antigravityUsageSignInHold } =
    await import('../providers/antigravity/antigravity-usage-credential-gate')
  const { ANTIGRAVITY_UNSUPPORTED_USAGE_COMMAND_REASON } =
    await import('../providers/antigravity/antigravity-usage-error')
  let old = false
  try {
    const runner = await prepareInactiveRunner(
      { networkProxySettings: () => options.networkProxySettings },
      options.signal,
      () => !options.isStillValid(),
      (status) => {
        old = status === 'old-agy'
      }
    )
    if (!runner) {
      return unavailable(
        old
          ? `Update agy to ${ANTIGRAVITY_MIN_INACTIVE_USAGE_VERSION} or newer to check saved account usage.`
          : 'The Antigravity CLI (agy) could not be found or verified.',
        'cli-unavailable',
        Date.now()
      )
    }
    const result = await fetchInactiveAntigravityAccountUsage(
      { id: profile.row.id, credentials: profile.credentials, profile },
      runner,
      {
        signal: options.signal,
        saveRenewal: async (input) => {
          await recorder.recordInactiveReadings!(options.target, [{ ...input, limits: null }])
        }
      }
    )
    if (result.kind === 'ok' || (result.kind === 'error' && result.limits)) {
      return result.limits!
    }
    if (result.kind === 'sign-in-hold') {
      return antigravityUsageSignInHold(Number.MAX_SAFE_INTEGER, Date.now())
    }
    return unavailable(
      result.kind === 'unsupported-runtime'
        ? ANTIGRAVITY_UNSUPPORTED_USAGE_COMMAND_REASON
        : 'The Antigravity CLI cannot read this saved login. Update agy and try again.',
      'usage-unavailable',
      Date.now()
    )
  } catch (error) {
    return savedLoginFailure(error)
  }
}

async function savedLoginFailure(error: unknown) {
  const { antigravityUsageUnavailable } =
    await import('../providers/antigravity/antigravity-usage-credential-gate')
  return antigravityUsageUnavailable(
    error instanceof Error && /locked/i.test(error.message)
      ? 'Unlock the saved Antigravity login and refresh usage.'
      : 'The saved Antigravity login could not be read.',
    'usage-unavailable',
    Date.now()
  )
}
