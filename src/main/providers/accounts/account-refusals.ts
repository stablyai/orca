import type { OrderedAccountProvider } from '#shared/agent-accounts/provider-account-order'
import * as codec from '#shared/agent-accounts/account-cooldown-codec'
import { getObservedAccountUsage } from '#shared/agent-usage/rate-limits/account-usage-observations'
import {
  usageResetTimes,
  withoutResetWindows
} from '#shared/agent-usage/rate-limits/without-reset-windows'
import { isRenewed } from '#shared/settings/account-fallback-cooldowns'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
import { stoppingWindowRecovered } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-verdict'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { AccountSwitchSettings } from './automatic-account-switch'
import { cutMarks, type RefusalCache } from './automatic-switch-adapter'

const bothWindows = (['5h', '7d'] as const).map((scope) => ({ provider: 'claude' as const, scope }))

type Refusals = HostUsageLimitCut['refused']
export function standingRefusals(
  refused: Refusals,
  now: number,
  p: OrderedAccountProvider,
  s: Partial<AccountSwitchSettings>,
  obs?: ReturnType<RateLimitService['cachedAccountUsage']>
) {
  const result = new Set<string | null>()
  const after = automaticAccountSwitchAfter(s, p)
  const receipts = s.automaticAccountSwitchHandledCuts?.[p] ?? []
  for (const cut of refused ?? []) {
    const { id, turnEndedAt } = cut
    const resetsAt = codec.effectiveCutCooldownResetAt(cut, now)
    if (turnEndedAt <= after || resetsAt <= now) {
      continue
    }
    const slot = { accountId: id, runtime: 'host' as const, wslDistro: null }
    const r = obs && getObservedAccountUsage(obs, slot)
    const fresh =
      r?.status === 'ok' && r.updatedAt > turnEndedAt && r.usageMetadata?.source !== 'live-session'
    const current = fresh && withoutResetWindows(r, now)
    const blockers =
      p === 'claude' && !cut.window && !cut.blockers?.length ? bothWindows : cut.blockers
    if (current && stoppingWindowRecovered({ ...cut, resetsAt, blockers }, current, true)) {
      continue
    }
    const payer = codec.hostCooldownPayer(p, id)!
    const { explicit, guessed } = cutMarks(p, payer, cut, now, receipts)
    const renewed = ([key, end]: [string, number]) => fresh && isRenewed(s, p, key, end, r, now)
    if (Object.keys(guessed).length || !Object.entries(explicit).every(renewed)) {
      result.add(id)
    }
  }
  return result
}

export function managedSwitchHistory(
  provider: OrderedAccountProvider,
  settings: () => Partial<AccountSwitchSettings>,
  usage: () =>
    | (Pick<RateLimitService, 'cachedAccountUsage'> &
        Partial<Pick<RateLimitService, 'cachedUsageRevision'>>)
    | null
) {
  return {
    after: () => automaticAccountSwitchAfter(settings(), provider),
    standing: (refused: Refusals, now: number, cache?: RefusalCache) => {
      if (cache && !refused?.length) {
        const empty = new Set<string | null>()
        cache.read = () => empty
        return empty
      }
      const service = usage()
      const revision = cache && service?.cachedUsageRevision?.()
      const obs = service?.cachedAccountUsage(provider, true)
      const s = settings()
      const ids = standingRefusals(refused, now, provider, s, obs)
      if (!cache || (service && revision === undefined)) {
        return ids
      }
      const after = automaticAccountSwitchAfter(s, provider)
      const receipts = s.automaticAccountSwitchHandledCuts?.[provider]
      const cooldowns = s.accountCooldowns?.[provider]
      const fallback = s.accountFallbackCooldowns?.[provider]
      let until = Infinity
      const expires = (at?: number | null) => {
        if (at != null && at > now) {
          until = Math.min(until, at)
        }
      }
      for (const cut of refused ?? []) {
        expires(codec.effectiveCutCooldownResetAt(cut, now))
        for (const blocker of cut.blockers ?? []) {
          expires(codec.effectiveCutCooldownResetAt(cut, now, [blocker]))
        }
        const reading =
          obs &&
          getObservedAccountUsage(obs, { accountId: cut.id, runtime: 'host', wslDistro: null })
        if (reading) {
          usageResetTimes(reading).forEach(expires)
        }
      }
      if (provider === 'codex') {
        Object.values(cooldowns ?? {}).forEach(expires)
      }
      cache.read = (at) => {
        const current = settings()
        return at >= now &&
          at < until &&
          service === usage() &&
          revision === service?.cachedUsageRevision?.() &&
          after === automaticAccountSwitchAfter(current, provider) &&
          receipts === current.automaticAccountSwitchHandledCuts?.[provider] &&
          cooldowns === current.accountCooldowns?.[provider] &&
          fallback === current.accountFallbackCooldowns?.[provider]
          ? ids
          : undefined
      }
      return ids
    }
  }
}
