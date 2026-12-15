import type { NextHostAccountResolution } from './next-account-resolution'
import { recoveryModelWindow } from './recovery-model-window'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import type { QuotaLineage } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { canonicalPath } from './account-recovery-history'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticAccountSwitchSkip
} from './automatic-switch-adapter'

export function quotaHomeResolver(resolve = canonicalPath) {
  const paths = new Map<string, Promise<string | null>>()
  return (witness: string) => (home: string) => {
    const key = JSON.stringify([witness, home])
    const path = paths.get(key) ?? resolve(home)
    paths.set(key, path)
    return path
  }
}

export async function visitedQuotaAccount(
  quota: QuotaLineage | undefined,
  id: string | null,
  home: string,
  resolve: (p: string) => Promise<string | null> = canonicalPath
) {
  if (!quota) {
    return
  }
  const path = normalizeRuntimePathForComparison(home)
  const direct = quota.visited.find((v) => v.id === id || v.home === path)
  if (direct) {
    return direct
  }
  const real = await resolve(home)
  if (real) {
    for (const previous of quota.visited) {
      if (previous.home === real || (await resolve(previous.home)) === real) {
        return previous
      }
    }
  }
  return undefined
}

// Decide unrelated histories separately. A successful selection invalidates the other groups' targets.
export async function chooseQuotaGroup(
  cuts: readonly AutomaticAccountSwitchCut[],
  choose: (
    group: readonly AutomaticAccountSwitchCut[],
    sources: readonly AutomaticAccountSwitchCut[]
  ) => Promise<AutomaticAccountSwitchResult | undefined>
) {
  const scope = (c: AutomaticAccountSwitchCut) =>
    recoveryModelWindow(c.record?.options?.model ?? c.subject?.model)
  const groups = Map.groupBy(cuts, (c) =>
    JSON.stringify([
      scope(c),
      c.cut.quota?.visited.map((v) => [v.id, v.home]),
      c.blockedFollowTarget && [c.sourceProof, c.home]
    ])
  )
  if (groups.size <= 1) {
    return choose(cuts, cuts)
  }
  const reasons: AutomaticAccountSwitchSkip[] = []
  const recovered = new Map<AutomaticAccountSwitchCut, number>()
  let sources = cuts
  // Resolve the narrower window before a general-purpose move can change the host.
  const windows = Map.groupBy(groups.values(), (group) => scope(group[0]!))
  for (const group of [...(windows.get('fableWeekly') ?? []), ...(windows.get(undefined) ?? [])]) {
    const result = await choose(group, sources)
    sources = []
    if (result && !('reasons' in result)) {
      const spent = reasons.filter((item) => item.reason === 'all-cooling-down')
      return spent.length ? { ...result, skippedReasons: spent } : result
    }
    if (result) {
      reasons.push(...result.reasons)
      result.recovered?.forEach((at, c) => recovered.set(c, at))
    }
  }
  return recovered.size ? { reasons, recovered } : reasons.length ? { reasons } : undefined
}

/** Usage only falls at a reset, so an older reading still vetoes while any spent window's known
 *  reset is ahead, even beside a spent window with no reset, unless the account signed in again. */
export function spentUntilKnownReset(
  latest: ProviderRateLimits | null | undefined,
  account: { lastAuthenticatedAt: number },
  modelWindow: 'fableWeekly' | undefined,
  now: number
): boolean {
  if (!latest || latest.status !== 'ok' || latest.updatedAt < account.lastAuthenticatedAt) {
    return false
  }
  return [latest.session, latest.weekly, latest.monthly, modelWindow && latest[modelWindow]].some(
    (window) =>
      window != null &&
      window.usedPercent >= 100 &&
      typeof window.resetsAt === 'number' &&
      Number.isFinite(window.resetsAt) &&
      window.resetsAt > now
  )
}

export function recoveredQuotaResets(
  cuts: readonly AutomaticAccountSwitchCut[],
  ids: ReadonlySet<string | null>,
  now: number
) {
  const recovered = new Map<AutomaticAccountSwitchCut, number>()
  for (const entry of cuts) {
    for (const previous of entry.cut.quota?.visited ?? []) {
      if (ids.has(previous.id)) {
        recovered.set(entry, Math.min(recovered.get(entry) ?? Infinity, previous.reset ?? now))
      }
    }
  }
  return recovered
}

export function exhaustedFollow(next: NextHostAccountResolution, target: string) {
  return (
    'reason' in next &&
    next.reason === 'all-cooling-down' &&
    !next.recoveredIds &&
    next.skipped?.some((s) => s.id === target && s.reason === 'coolingDown')
  )
}
