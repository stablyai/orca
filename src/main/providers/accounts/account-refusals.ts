import type { OrderedAccountProvider } from '#shared/agent-accounts/provider-account-order'
import * as codec from '#shared/agent-accounts/account-cooldown-codec'
import { getObservedAccountUsage } from '#shared/agent-usage/rate-limits/account-usage-observations'
import { withoutResetWindows } from '#shared/agent-usage/rate-limits/without-reset-windows'
import { cooldownBucketWindow } from '#shared/settings/account-fallback-cooldowns'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
import { stoppingWindowRecovered } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-verdict'
import type { HostUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { AccountSwitchSettings } from './automatic-account-switch'
import { cutMarks } from './automatic-switch-adapter'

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
  const history = refused ?? []
  for (const cut of history) {
    const { id, turnEndedAt } = cut
    const resetsAt = codec.effectiveCutCooldownResetAt(cut, now)
    if (turnEndedAt <= after || resetsAt <= now) {
      continue
    }
    // One early return per message: a second refusal inside the first one's block stands.
    const again = (o: (typeof history)[number]) =>
      o.id === id &&
      o.turnEndedAt > after &&
      o.turnEndedAt < turnEndedAt &&
      codec.effectiveCutCooldownResetAt(o, now) > turnEndedAt
    if (history.some(again)) {
      result.add(id)
      continue
    }
    const slot = { accountId: id, runtime: 'host' as const, wslDistro: null }
    const r = obs && getObservedAccountUsage(obs, slot)
    const fresh =
      r?.status === 'ok' &&
      !r.usageMetadata?.hydrated &&
      r.updatedAt > turnEndedAt &&
      r.usageMetadata?.source !== 'live-session'
    const current = fresh && withoutResetWindows(r, now)
    // Codex readings round window lengths, so match its session and week by kind.
    if (current && (p === 'codex' || !cut.blockers?.length)) {
      const blockers = p === 'claude' && !cut.window ? bothWindows : cut.blockers
      const window = blockers?.length ? undefined : cut.window
      if (stoppingWindowRecovered({ ...cut, window, resetsAt, blockers }, current, true)) {
        continue
      }
    }
    const payer = codec.hostCooldownPayer(p, id)!
    const { explicit, guessed } = cutMarks(p, payer, cut, now, receipts)
    const recovered = (key: string) => {
      const bucket = codec.decodeAccountCooldownKey(p, key)?.bucket
      return current && bucket && (cooldownBucketWindow(current, bucket)?.usedPercent ?? 100) <= 50
    }
    if (!Object.keys(guessed).every(recovered) || !Object.keys(explicit).every(recovered)) {
      result.add(id)
    }
  }
  return result
}

export function managedSwitchHistory(
  provider: OrderedAccountProvider,
  settings: () => Partial<AccountSwitchSettings>,
  usage: () => Pick<RateLimitService, 'cachedAccountUsage'> | null
) {
  return {
    after: () => automaticAccountSwitchAfter(settings(), provider),
    standing: (refused: Refusals, now: number) => {
      const obs = usage()?.cachedAccountUsage(provider, true)
      return standingRefusals(refused, now, provider, settings(), obs)
    }
  }
}
