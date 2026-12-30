import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../../shared/agent-accounts/managed-account-types'
import {
  claudePlanRefusedAt,
  CLAUDE_NO_PLAN_COOLDOWN_MS
} from '#shared/agent-usage/rate-limits/usage-sign-out'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import {
  classifyAccountUsage,
  isFableModel,
  latestAccountReading,
  spentUntilKnownReset,
  usageRejectsLogin
} from '../../../providers/accounts/next-account-resolution'
import { normalizeProviderAccountOrder } from '../../../../shared/agent-accounts/provider-account-order'
import { switchDestinationBlock } from '../../../../shared/agent-accounts/switch-destination'
import { readPausedAccountIds } from '../../../../shared/settings/paused-accounts'
import { effectiveProviderCooldowns } from '../../../../shared/settings/account-fallback-cooldowns'
import { STALE_THRESHOLD_MS as STALE } from '../../../rate-limits/service/service-types'
import * as demandEval from '../../../../shared/agent-accounts/next-account-in-order'
import * as codec from '../../../../shared/agent-accounts/account-cooldown-codec'
import type { AgyQuotaGroup } from '../../../antigravity/accounts/agy-quota-group'
import { AGY_HOST_SELECTION } from '../../../antigravity/accounts/agy-account-selection'
import { savedChatAuthIsPersonal } from '../../../antigravity/chat/antigravity-chat-route'
import { antigravitySignInHoldsNativeLogin } from '../../../antigravity/chat/antigravity-chat-sign-in'

export type LimitScope = 'claude' | 'fable' | 'codex' | AgyQuotaGroup
export type LimitUsage = Pick<
  RateLimitService,
  | 'cachedAccountUsage'
  | 'cachedAntigravityAccounts'
  | 'cachedUsageRevision'
  | 'onStateChange'
  | 'onUsageChange'
>
type Reading = ReturnType<typeof latestAccountReading>
type Auth = { lastAuthenticatedAt: number; signedOutAt?: number }
type Primitive = string | number | boolean | null | undefined

export const scopeProvider = (scope: LimitScope) =>
  scope === 'fable' ? 'claude' : scope === 'claude' || scope === 'codex' ? scope : 'antigravity'

export function limitScope(provider: string, model?: string, group?: string): LimitScope {
  if (provider === 'codex') {
    return 'codex'
  }
  return provider === 'claude'
    ? isFableModel(model)
      ? 'fable'
      : 'claude'
    : group === 'gemini' || group === '3p'
      ? group
      : 'all'
}

const freshThrough = (reading: NonNullable<Reading>) => reading.updatedAt + STALE + 1
const freshEnd = (reading: Reading, spent: number | null | undefined) =>
  reading && spent !== undefined ? Math.min(spent ?? Infinity, freshThrough(reading)) : 0

export function managedBackup(
  reading: Reading,
  account: Auth,
  model: 'fableWeekly' | undefined,
  cooldown: number,
  now: number
): [string, number] {
  if (
    (account.signedOutAt ?? -Infinity) >= account.lastAuthenticatedAt ||
    usageRejectsLogin(reading, account, now)
  ) {
    const planRefusedAt = reading ? claudePlanRefusedAt(reading) : undefined
    return ['signed-out', (planRefusedAt ?? Infinity) + CLAUDE_NO_PLAN_COOLDOWN_MS]
  }
  const usage = classifyAccountUsage(reading, account, model, now)
  if (cooldown > now || usage === 'spent') {
    const known = spentUntilKnownReset(reading, account, model, now) ?? 0
    const fresh =
      reading && freshThrough(reading) > now
        ? demandEval.subscriptionSpentUntil(reading, model, now)
        : undefined
    return ['blocked', Math.max(cooldown, known, freshEnd(reading, fresh))]
  }
  return [usage, usage === 'room' && reading ? freshThrough(reading) : Infinity]
}

export function limitProjector(
  settings: Partial<AccountSwitchSettings>,
  usage: LimitUsage | null | undefined,
  now: number
) {
  type Obs = ReturnType<LimitUsage['cachedAccountUsage']>
  const observed = new Map<
    'claude' | 'codex',
    { service: LimitUsage; revision: number; observations: Obs }
  >()
  const readObserved = (lane: 'claude' | 'codex') => {
    if (usage && !observed.has(lane)) {
      const revision = usage.cachedUsageRevision()
      const observations = usage.cachedAccountUsage(lane, true)
      observed.set(lane, { service: usage, revision, observations })
    }
    return observed.get(lane)
  }
  let agy: ReturnType<LimitUsage['cachedAntigravityAccounts']> | undefined
  return (scope: LimitScope, adapter: AutomaticSwitchAdapter) => {
    const provider = scopeProvider(scope)
    const tuple: Primitive[] = [
      adapter.after(),
      settings.automaticAccountSwitchStrategy === 'fixed'
    ]
    let next = Infinity
    const deadline = (at: number) => {
      if (at > now) {
        next = Math.min(next, at)
      }
    }
    const targetHold = (
      id: string | null,
      group: string | demandEval.AccountQuotaDemand | undefined,
      cooldown: number,
      end: number
    ) => {
      const hold = adapter.targetHold?.(id, group, now)
      tuple.push(hold !== undefined)
      deadline(Math.max(cooldown, end || hold || 0))
    }
    const paused = readPausedAccountIds(settings, provider)
    const demand = demandEval.deriveAccountQuotaDemand({ provider, group: scope })
    const indexed = provider === 'antigravity' ? undefined : readObserved(provider)
    const cdIdx = codec.indexProviderCooldowns(
      provider,
      effectiveProviderCooldowns(settings, provider, usage, now, indexed)
    )
    const cooldown = (id: string | null) => {
      const p = [codec.hostCooldownPayer(provider, id)]
      return demandEval.payerCooldownUntil(provider, p, demand, cdIdx, now) ?? 0
    }
    const holdOpts = { staleMs: STALE, allowOverage: true, retainStale: false }
    const freshSpent = (r: Reading) => {
      const v = demandEval.evaluatePayerDemand(demand, r, now, holdOpts)
      return v.status === 'spent' ? freshEnd(r, v.freesAt) : 0
    }
    if (provider !== 'antigravity') {
      const lane = provider
      const model = scope === 'fable' ? 'fableWeekly' : undefined
      const readings = indexed?.observations
      const selected = hostSelectionId(lane, settings)
      const system = latestAccountReading(readings, null)
      const target = (id: string | null) => {
        const reading = id === null ? system : latestAccountReading(readings, id)
        const cd = cooldown(id)
        tuple.push(cd > now)
        deadline(cd)
        targetHold(id, demand, cd, freshSpent(reading))
      }
      tuple.push(selected)
      target(selected)
      if (lane === 'claude' && selected !== null) {
        target(null)
      }
      const roster: readonly (ClaudeManagedAccount | CodexManagedAccount)[] | undefined =
        lane === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts
      for (const account of normalizeProviderAccountOrder(
        roster ?? [],
        settings.providerAccountOrder?.[lane]
      )) {
        const block = switchDestinationBlock(account, paused)
        if (account.id === selected || block === 'other-runtime') {
          continue
        }
        tuple.push(account.id, block ?? account.lastAuthenticatedAt)
        if (!block) {
          const backup = (reading: Reading, id: string | null) => {
            const [state, end] = managedBackup(reading, account, model, cooldown(id), now)
            tuple.push(state)
            deadline(end)
          }
          backup(latestAccountReading(readings, account.id), account.id)
          if (lane === 'claude' && selected !== null) {
            backup(system, null)
          }
        }
      }
    } else if (scope === 'gemini' || scope === '3p' || scope === 'all') {
      agy ??= usage?.cachedAntigravityAccounts() ?? []
      const current = AGY_HOST_SELECTION.current()
      const target = AGY_HOST_SELECTION.target()
      const host = adapter.terminal?.hostAccount() ?? null
      tuple.push(
        current,
        target,
        AGY_HOST_SELECTION.selectionRevision(),
        savedChatAuthIsPersonal(settings.antigravityChatAuth),
        !antigravitySignInHoldsNativeLogin()
      )
      const canonicalId = (id: string) => codec.canonicalCooldownPayerId('antigravity', id)
      const active = host === null ? undefined : canonicalId(host)
      targetHold(
        host,
        scope,
        active ? cooldown(active) : 0,
        freshSpent(agy.find((account) => account.accountId === active)?.rateLimits ?? null)
      )
      const seenIds = new Set<string>()
      for (const { accountId, rateLimits } of agy) {
        const id = canonicalId(accountId)
        seenIds.add(id)
        tuple.push(accountId, AGY_HOST_SELECTION.updatedAt(accountId), paused.has(accountId))
        if (id !== active && !paused.has(accountId)) {
          const blocked = Math.max(cooldown(accountId), freshSpent(rateLimits))
          tuple.push(blocked > now)
          deadline(blocked)
        }
      }
      const sources = [...cdIdx.keys()].flatMap((k) => (k.startsWith('m:') ? [k.slice(2)] : []))
      for (const id of sources.sort()) {
        if (seenIds.has(canonicalId(id))) {
          continue
        }
        const at = cooldown(id)
        if (at > now) {
          tuple.push(id)
          deadline(at)
        }
      }
    }
    return { tuple, next }
  }
}
