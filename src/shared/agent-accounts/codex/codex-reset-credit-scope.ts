import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget,
  RateLimitWindow
} from '../../agent-usage/rate-limits/rate-limit-types'
import type { CodexManagedAccountSummary } from '../managed-account-types'

export type CodexResetCreditExpectedScope = {
  target: RateLimitRuntimeTarget
  accountId: string
  accountRevision: number
  offerRevision: string
}

type BuildCodexResetCreditExpectedScopeOptions = {
  target: RateLimitRuntimeTarget
  account: Pick<
    CodexManagedAccountSummary,
    'id' | 'managedHomeRuntime' | 'wslDistro' | 'updatedAt'
  > | null
  limits: ProviderRateLimits | null
}

function windowRevision(window: RateLimitWindow | null): readonly unknown[] | null {
  if (!window) {
    return null
  }
  return [window.usedPercent, window.windowMinutes, window.resetsAt]
}

function listedCreditsRevision(limits: ProviderRateLimits): string {
  const credits = limits.rateLimitResetCredits
  const creditRows = [...(credits?.credits ?? [])]
    .map((credit) => [credit.status, credit.expiresAt, credit.grantedAt] as const)
    .sort((left, right) => {
      const leftKey = JSON.stringify(left)
      const rightKey = JSON.stringify(right)
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0
    })

  return `v1:${JSON.stringify([
    credits?.availableCount ?? 0,
    credits?.totalEarnedCount ?? null,
    credits?.nextExpiresAt ?? null,
    creditRows
  ]).slice(0, -1)},`
}

function buildOfferRevision(limits: ProviderRateLimits): string {
  // Include fetch revision in the opaque CAS token so refresh invalidates confirmations based on old quota data.
  return `${listedCreditsRevision(limits)}${JSON.stringify([
    windowRevision(limits.session),
    windowRevision(limits.weekly),
    limits.updatedAt
  ]).slice(1)}`
}

export type AnnouncedCodexResetCredit = { id: string; expiresAt: number }

/** The reset whose expiry the offer shows, lowest id on a tie; null when the reading gives it no id. */
export function getAnnouncedCodexResetCredit(
  limits: ProviderRateLimits | null
): AnnouncedCodexResetCredit | null {
  const resets = limits?.rateLimitResetCredits
  let announced: AnnouncedCodexResetCredit | null = null
  for (const { id, status, expiresAt } of resets?.credits ?? []) {
    if (
      id &&
      status === 'available' &&
      expiresAt !== null &&
      expiresAt === resets?.nextExpiresAt &&
      (!announced || id < announced.id)
    ) {
      announced = { id, expiresAt }
    }
  }
  return announced
}

/** The reset an earlier offer announced; null once the listed resets differ from that offer's. */
export function findOfferedCodexResetCredit(
  offerRevision: string,
  limits: ProviderRateLimits | null
): AnnouncedCodexResetCredit | null {
  return limits && offerRevision.startsWith(listedCreditsRevision(limits))
    ? getAnnouncedCodexResetCredit(limits)
    : null
}

export function buildCodexResetCreditExpectedScope({
  target,
  account,
  limits
}: BuildCodexResetCreditExpectedScopeOptions): CodexResetCreditExpectedScope | null {
  if (!account || limits?.provider !== 'codex') {
    return null
  }
  if ((limits.rateLimitResetCredits?.availableCount ?? 0) <= 0) {
    return null
  }
  if (
    !account.id.trim() ||
    account.id.length > 512 ||
    !Number.isSafeInteger(account.updatedAt) ||
    account.updatedAt < 0 ||
    !Number.isSafeInteger(limits.updatedAt) ||
    limits.updatedAt < 0
  ) {
    return null
  }

  const accountRuntime = account.managedHomeRuntime ?? 'host'
  if (target.runtime === 'host') {
    if (target.wslDistro !== null || accountRuntime !== 'host') {
      return null
    }
  } else {
    const targetDistro = target.wslDistro?.trim()
    const accountDistro = account.wslDistro?.trim()
    if (
      !targetDistro ||
      targetDistro.length > 255 ||
      accountRuntime !== 'wsl' ||
      accountDistro !== targetDistro
    ) {
      return null
    }
  }

  const offerRevision = buildOfferRevision(limits)
  if (offerRevision.length > 4_096) {
    return null
  }

  return {
    target: {
      runtime: target.runtime,
      wslDistro: target.runtime === 'wsl' ? target.wslDistro!.trim() : null
    },
    accountId: account.id,
    accountRevision: account.updatedAt,
    offerRevision
  }
}

type CodexResetScopeSnapshot = {
  codex: {
    accounts: readonly NonNullable<BuildCodexResetCreditExpectedScopeOptions['account']>[]
    activeAccountIdsByRuntime?: { host: string | null; wsl: Record<string, string | null> }
  }
  rateLimits: { codexTarget: RateLimitRuntimeTarget; codex: ProviderRateLimits | null }
}

/** The account a host's shown Codex usage belongs to: its selection for that usage's runtime. */
export function getActiveCodexAccountIdForRateLimitTarget(
  snapshot: Pick<CodexResetScopeSnapshot, 'codex'> & {
    rateLimits: Pick<CodexResetScopeSnapshot['rateLimits'], 'codexTarget'>
  }
): string | null {
  const target = snapshot.rateLimits.codexTarget
  const selection = snapshot.codex.activeAccountIdsByRuntime
  if (!selection) {
    return null
  }
  if (target.runtime === 'host') {
    return target.wslDistro === null ? selection.host : null
  }
  const distro = target.wslDistro?.trim()
  return distro ? (selection.wsl[distro] ?? null) : null
}

/** Scope a reset to the account a host's accounts snapshot shows usage for. */
export function buildActiveCodexResetCreditExpectedScope(
  snapshot: CodexResetScopeSnapshot
): CodexResetCreditExpectedScope | null {
  const activeAccountId = getActiveCodexAccountIdForRateLimitTarget(snapshot)
  const account = activeAccountId
    ? (snapshot.codex.accounts.find((candidate) => candidate.id === activeAccountId) ?? null)
    : null
  return buildCodexResetCreditExpectedScope({
    target: snapshot.rateLimits.codexTarget,
    account,
    limits: snapshot.rateLimits.codex
  })
}
