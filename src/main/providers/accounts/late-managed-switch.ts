import type { AutomaticAccountSwitchRequest } from './automatic-account-switch'
import { filterManagedSwitchCuts } from './automatic-switch-onward-cuts'
import { effectiveCutCooldownResetAt } from '../../../shared/agent-accounts/account-cooldown-codec'
import {
  formatHandledSwitchWalkEntry,
  readHandledSwitchRoot
} from '../../../shared/settings/host-owned-settings'
import { automaticHostPick } from './host-account-mutation-queue'
import type { AccountSwitchSettings } from './automatic-switch-reason'
import type { AutomaticAccountSwitchCut as Cut } from './automatic-switch-adapter'

export function lateManagedSwitch(
  request: AutomaticAccountSwitchRequest,
  host: string | null,
  { settings, now }: { settings: () => AccountSwitchSettings; now: () => number },
  handled: ReadonlySet<string>,
  key: (cut: Cut) => string
) {
  const { provider, cuts: batch, targetHold, isCurrent, hasRoom } = request
  const automatic = () => host !== null && automaticHostPick(provider, settings()) === host
  const spent = (c: Cut) => targetHold?.(host, c.record?.options?.model, now()) !== undefined
  const include = (c: Cut) => {
    if (!host || !c.record || c.sourceProof?.kind !== 'managed' || !spent(c)) {
      return false
    }
    c.hostSpent = true
    const root = readHandledSwitchRoot(handled, key(c))
    return automatic() && !root.stopped && !root.visited.has(host)
  }
  const current = (cuts: readonly Cut[]) =>
    cuts.every((c) => !c.hostSpent || (automatic() && spent(c)))
  const tried = (c: Cut) => {
    const ids = readHandledSwitchRoot(handled, key(c)).visited
    if (c.launchedAccountId) {
      ids.add(c.launchedAccountId)
    }
    if (host) {
      ids.add(host)
    }
    return [...ids]
  }
  return {
    filter: (after: number, at: number, count: number) =>
      filterManagedSwitchCuts(
        batch,
        after,
        at,
        host,
        count,
        handled,
        key,
        effectiveCutCooldownResetAt,
        isCurrent,
        hasRoom,
        include
      ),
    current,
    excluded: (cuts: readonly Cut[]) =>
      cuts.some((c) => c.hostSpent)
        ? new Set(cuts.filter((c) => c.hostSpent).flatMap(tried))
        : undefined,
    marker: (c: Cut) => (c.hostSpent ? formatHandledSwitchWalkEntry(key(c), tried(c)) : key(c)),
    // The original charge was recorded before selection. Never charge the host for it.
    forCommit: (c: Cut): Cut => (c.hostSpent ? { ...c, sourceProof: { kind: 'legacy' } } : c)
  }
}
