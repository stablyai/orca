import { resolveRuntimeSelection } from '../runtime-selection'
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

/** The offer a local reset click was made on; the system login has no saved account to name. */
export type ShownCodexResetOffer =
  | CodexResetCreditExpectedScope
  | { target: RateLimitRuntimeTarget; accountId: null; offerRevision: string }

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

export function buildCodexResetOfferRevision(limits: ProviderRateLimits): string {
  const credits = limits.rateLimitResetCredits
  const creditRows = [...(credits?.credits ?? [])]
    .map((credit) => [credit.status, credit.expiresAt, credit.grantedAt] as const)
    .sort((left, right) => {
      const leftKey = JSON.stringify(left)
      const rightKey = JSON.stringify(right)
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0
    })

  // Include fetch revision in the opaque CAS token so refresh invalidates confirmations based on old quota data.
  return `v1:${JSON.stringify([
    credits?.availableCount ?? 0,
    credits?.totalEarnedCount ?? null,
    credits?.nextExpiresAt ?? null,
    creditRows,
    windowRevision(limits.session),
    windowRevision(limits.weekly),
    limits.updatedAt
  ])}`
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
      accountDistro?.toLowerCase() !== targetDistro.toLowerCase()
    ) {
      return null
    }
  }

  const offerRevision = buildCodexResetOfferRevision(limits)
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

export function buildShownCodexResetOffer({
  target,
  accountId,
  accounts,
  limits
}: {
  target: RateLimitRuntimeTarget
  accountId: string | null
  accounts: readonly NonNullable<BuildCodexResetCreditExpectedScopeOptions['account']>[]
  limits: ProviderRateLimits | null
}): ShownCodexResetOffer | null {
  if (accountId === null) {
    return limits && { target, accountId, offerRevision: buildCodexResetOfferRevision(limits) }
  }
  const account = accounts.find((candidate) => candidate.id === accountId) ?? null
  return buildCodexResetCreditExpectedScope({ target, account, limits })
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
  if (!distro) {
    return null
  }
  const result = resolveRuntimeSelection(selection, target)
  return result.kind === 'selected' ? result.accountId : null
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
