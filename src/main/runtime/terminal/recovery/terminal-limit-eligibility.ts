import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../../shared/agent-accounts/managed-account-types'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import {
  classifyAccountUsage,
  hostCooldownAccountKey,
  isFableModel,
  latestAccountReading,
  spentUntilKnownReset,
  usageRejectsLogin
} from '../../../providers/accounts/next-account-resolution'
import { normalizeProviderAccountOrder } from '../../../../shared/agent-accounts/provider-account-order'
import { switchDestinationBlock } from '../../../../shared/agent-accounts/switch-destination'
import { readPausedAccountIds } from '../../../../shared/settings/paused-accounts'
import { cooldownHolds } from '../../../../shared/settings/account-fallback-cooldowns'
import { subscriptionSpentUntil } from '../../../../shared/agent-accounts/next-account-in-order'
import { overageCarriesTurns } from '../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { STALE_THRESHOLD_MS as STALE } from '../../../rate-limits/service/service-types'
import {
  agyCooldownUntil,
  agyGroupSpentUntil,
  type AgyQuotaGroup
} from '../../../antigravity/agy-quota-group'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { savedChatAuthIsPersonal } from '../../../antigravity/antigravity-chat-route'
import { antigravitySignInHoldsNativeLogin } from '../../../antigravity/antigravity-chat-sign-in'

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
    usageRejectsLogin(reading, account)
  ) {
    return ['signed-out', Infinity]
  }
  const usage = classifyAccountUsage(reading, account, model, now)
  if (cooldown > now || usage === 'spent') {
    const known = spentUntilKnownReset(reading, account, model, now) ?? 0
    const fresh =
      reading && freshThrough(reading) > now
        ? subscriptionSpentUntil(reading, model, now)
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
  const observed = new Map<
    'claude' | 'codex',
    ReturnType<LimitUsage['cachedAccountUsage']> | undefined
  >()
  let agy: ReturnType<LimitUsage['cachedAntigravityAccounts']> | undefined
  return (scope: LimitScope, adapter: AutomaticSwitchAdapter) => {
    const provider = scopeProvider(scope)
    const cooldowns = settings.accountCooldowns?.[provider]
    const tuple: Primitive[] = [adapter.after()]
    let next = Infinity
    const deadline = (at: number) => {
      if (at > now) {
        next = Math.min(next, at)
      }
    }
    const targetHold = (
      id: string | null,
      group: string | undefined,
      cooldown: number,
      end: number
    ) => {
      const hold = adapter.targetHold?.(id, group, now)
      tuple.push(hold !== undefined)
      deadline(Math.max(cooldown, end || hold || 0))
    }
    const paused = readPausedAccountIds(settings, provider)
    if (provider !== 'antigravity') {
      const lane = provider
      const model = scope === 'fable' ? 'fableWeekly' : undefined
      if (!observed.has(lane)) {
        observed.set(lane, usage?.cachedAccountUsage(lane, true))
      }
      const readings = observed.get(lane)
      const selected = hostSelectionId(lane, settings)
      const system = latestAccountReading(readings, null)
      const cooldown = (id: string | null, r: Reading) => {
        const k = hostCooldownAccountKey(lane, id)
        return cooldownHolds(settings, lane, k, r, now) ? (cooldowns?.[k] ?? 0) : 0
      }
      const target = (id: string | null) => {
        const reading = id === null ? system : latestAccountReading(readings, id)
        const spent =
          reading && freshThrough(reading) > now && !overageCarriesTurns(reading.extraUsage)
            ? subscriptionSpentUntil(reading, undefined, now)
            : undefined
        const cd = cooldown(id, reading)
        tuple.push(cd > now)
        deadline(cd)
        targetHold(id, undefined, cd, freshEnd(reading, spent))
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
            const [state, end] = managedBackup(reading, account, model, cooldown(id, reading), now)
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
      const canonicalId = (id: string) => id.replace(/^auth:oauth-business:(?!boot:)/, '')
      const active = host === null ? undefined : canonicalId(host)
      const cooldown = (id: string) => agyCooldownUntil(cooldowns, id, scope, now) ?? 0
      const spent = (reading: Reading) =>
        freshEnd(reading, agyGroupSpentUntil(reading, scope, now, STALE))
      targetHold(
        host,
        scope,
        active ? cooldown(active) : 0,
        spent(agy.find((account) => account.accountId === active)?.rateLimits ?? null)
      )
      const seenIds = new Set<string>()
      for (const { accountId, rateLimits } of agy) {
        const id = canonicalId(accountId)
        seenIds.add(id)
        tuple.push(accountId, AGY_HOST_SELECTION.updatedAt(accountId), paused.has(accountId))
        if (id !== active && !paused.has(accountId)) {
          const blocked = Math.max(cooldown(accountId), spent(rateLimits))
          tuple.push(blocked > now)
          deadline(blocked)
        }
      }
      const sources = new Set(
        Object.keys(cooldowns ?? {}).map((key) => key.replace(/:(?:all|gemini|3p)$/, ''))
      )
      for (const id of [...sources].sort()) {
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
