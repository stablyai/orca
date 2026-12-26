import { isFableModel, resolveNextHostAccountLogged } from './next-account-resolution'
import type { AutomaticAccountSwitchRequest } from './automatic-account-switch'
import { filterManagedSwitchCuts } from './automatic-switch-onward-cuts'
import { effectiveCutCooldownResetAt } from '../../../shared/agent-accounts/account-cooldown-codec'
import {
  formatHandledSwitchWalkEntry,
  readHandledSwitchRoot
} from '../../../shared/settings/host-owned-settings'
import { automaticHostPick } from './host-account-mutation-queue'
import type { AccountSwitchSettings } from './automatic-switch-reason'
import type {
  AutomaticAccountSwitchCut as Cut,
  AutomaticAccountSwitchSkip
} from './automatic-switch-adapter'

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
  // An exhausted model or a tried account rules out a destination only for that chat.
  async function search(
    cuts: Cut[],
    input: Omit<Parameters<typeof resolveNextHostAccountLogged>[0], 'affectedChats'>
  ) {
    const groups = () =>
      Map.groupBy(cuts, (c) => {
        const scope = provider === 'claude' && isFableModel(c.record?.options?.model)
        return JSON.stringify([scope, c.hostSpent && tried(c).sort()])
      })
    const batches = cuts.some((c) => c.hostSpent)
      ? [...groups().values()].sort((a, b) => Number(!!a[0].hostSpent) - Number(!!b[0].hostSpent))
      : [cuts]
    const reasons: AutomaticAccountSwitchSkip[] = []
    for (const batch of batches) {
      const next = await resolveNextHostAccountLogged({
        ...input,
        affectedChats: batch.map((c) =>
          c.record
            ? { record: c.record }
            : { accountHome: c.home, ...(c.subject?.model ? { model: c.subject.model } : {}) }
        ),
        skipIds: batch[0].hostSpent ? new Set(tried(batch[0])) : undefined
      })
      if ('candidate' in next || batches.length === 1) {
        return { next, batch }
      }
      for (const cut of batch) {
        reasons.push({ cut, reason: next.reason })
      }
    }
    return { reasons }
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
    search,
    marker: (c: Cut) => (c.hostSpent ? formatHandledSwitchWalkEntry(key(c), tried(c)) : key(c)),
    // The original charge was recorded before selection. Never charge the host for it.
    forCommit: (c: Cut): Cut => (c.hostSpent ? { ...c, sourceProof: { kind: 'legacy' } } : c)
  }
}
