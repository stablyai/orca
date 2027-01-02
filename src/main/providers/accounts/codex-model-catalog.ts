import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as codec from '#shared/agent-accounts/account-cooldown-codec'
import * as order from '#shared/agent-accounts/next-account-in-order'
import type { CodexManagedAccount } from '#shared/agent-accounts/managed-account-types'
import { switchDestinationBlock } from '#shared/agent-accounts/switch-destination'
import { agentSessionAccountHomePath } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getObservedAccountUsage } from '#shared/agent-usage/rate-limits/account-usage-observations'
import { normalizeRuntimePathForComparison as norm } from '#shared/file-access/cross-platform-path'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { getSystemCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import type { RecoveryHistorySubject } from './account-recovery-history'
import { automaticHostPick } from './host-account-mutation-queue'
import type { AccountSwitchSettings } from './automatic-switch-reason'

export const CODEX_MODEL_LIST_FRESH_MS = 24 * 60 * 60_000
export type CodexSavedModelList = {
  fetchedAt: number
  clientVersion?: string
  slugs: ReadonlySet<string>
}
export type CodexModelCache = Map<string, Promise<CodexSavedModelList | null>>
export type CodexModelEvalCtx = {
  currentHome?: string
  accounts: readonly CodexManagedAccount[]
  models: readonly string[]
  now: number
  cache: CodexModelCache
}

const EMPTY: ReadonlySet<string> = new Set()
const text = (v: unknown) => (typeof v === 'string' ? v.trim() || undefined : undefined)
const valid = (l: CodexSavedModelList | null, now: number) => (l && l.fetchedAt <= now ? l : null)

const parseCatalog = (raw: string): CodexSavedModelList | null => {
  const o: unknown = parseJsonWithoutByteOrderMark(raw)
  const fetchedAt =
    o && typeof o === 'object' && !Array.isArray(o) && 'fetched_at' in o
      ? Date.parse(text(o.fetched_at) ?? '')
      : Number.NaN
  const models =
    o && typeof o === 'object' && !Array.isArray(o) && 'models' in o && Array.isArray(o.models)
      ? o.models
      : null
  if (!Number.isFinite(fetchedAt) || !models) {
    return null
  }
  const slugs = new Set(
    models
      .map((m) => (m && typeof m === 'object' && 'slug' in m ? text(m.slug) : undefined))
      .filter((s): s is string => Boolean(s))
  )
  // Codex empties models_cache.json when a login is rejected; treat empty as unknown.
  if (!slugs.size) {
    return null
  }
  const clientVersion =
    o && typeof o === 'object' && 'client_version' in o ? text(o.client_version) : undefined
  return { fetchedAt, ...(clientVersion ? { clientVersion } : {}), slugs }
}

export function readCodexSavedModelList(home: string, cache?: CodexModelCache) {
  const key = norm(home)
  const hit = cache?.get(key)
  if (hit) {
    return hit
  }
  const p = readFile(join(home, 'models_cache.json'), 'utf8')
    .then(parseCatalog)
    .catch(() => null)
  cache?.set(key, p)
  return p
}

export async function evaluateCodexAccountModels(
  home: string,
  signedInAt: number,
  { currentHome, accounts, models, now, cache }: CodexModelEvalCtx
): Promise<'ok' | 'skip' | 'tryLast'> {
  const list = models.length ? valid(await readCodexSavedModelList(home, cache), now) : null
  const missing =
    list && list.fetchedAt > signedInAt ? models.filter((m) => !list.slugs.has(m)) : []
  if (!list || !missing.length) {
    return 'ok'
  }
  const seen = new Set([norm(home)])
  const homes = accounts
    .filter((a) => switchDestinationBlock(a, EMPTY) !== 'other-runtime')
    .map((a) => a.managedHomePath)
  let known = false
  for (const h of currentHome ? [currentHome, ...homes] : homes) {
    if (seen.has(norm(h))) {
      continue
    }
    seen.add(norm(h))
    const other = valid(await readCodexSavedModelList(h, cache), now)
    if (other && missing.some((m) => other.slugs.has(m))) {
      known = true
      break
    }
  }
  if (!known) {
    return 'ok'
  }
  const cur = currentHome ? valid(await readCodexSavedModelList(currentHome, cache), now) : null
  const sameVer = Boolean(cur?.clientVersion && list.clientVersion === cur.clientVersion)
  return now - list.fetchedAt <= CODEX_MODEL_LIST_FRESH_MS && sameVer ? 'skip' : 'tryLast'
}

export async function codexSelectedAccountLacksModel(
  settings: Partial<AccountSwitchSettings>,
  id: string | null,
  rawModel: string | undefined,
  src: { home?: string; accountId?: string | null },
  now: number,
  cache?: CodexModelCache
): Promise<boolean> {
  const model = text(rawModel)
  const accounts = settings.codexManagedAccounts ?? []
  const sel =
    model &&
    id &&
    isAutomaticSwitchingOn(settings, 'codex') &&
    automaticHostPick('codex', settings) === id
      ? accounts.find((a) => a.id === id)
      : undefined
  if (!model || !sel || switchDestinationBlock(sel, EMPTY) === 'other-runtime') {
    return false
  }
  const byId =
    src.accountId === null
      ? getSystemCodexHomePath()
      : accounts.find((a) => a.id === src.accountId)?.managedHomePath
  const ctx = {
    currentHome: src.home ?? byId,
    accounts,
    models: [model],
    now,
    cache: cache ?? new Map()
  }
  return (
    (await evaluateCodexAccountModels(sel.managedHomePath, sel.lastAuthenticatedAt, ctx)) === 'skip'
  )
}

export async function activeCodexAccountLacksModel(
  input: {
    activeAccount: { id: string | null; home: string }
    settings: { codexManagedAccounts?: readonly CodexManagedAccount[] }
    observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined
    affectedChats: readonly RecoveryHistorySubject[]
    now: number
  },
  demand: order.AccountQuotaDemand,
  cd: codec.ProviderCooldownIndex,
  codexCtx: CodexModelEvalCtx | undefined
): Promise<boolean> {
  const { activeAccount: a, settings, observations: obs, affectedChats, now } = input
  const act = a.id ? settings.codexManagedAccounts?.find((x) => x.id === a.id) : undefined
  if (!codexCtx || !act) {
    return false
  }
  const r =
    (obs && getObservedAccountUsage(obs, { accountId: a.id, runtime: 'host', wslDistro: null })) ??
    null
  const opts = {
    payers: [codec.hostCooldownPayer('codex', a.id)],
    cd,
    auth: act,
    staleMs: STALE_THRESHOLD_MS
  }
  if (order.evaluatePayerDemand(demand, r, now, opts).status === 'spent') {
    return false
  }
  const f = affectedChats[0]
  const src = f && agentSessionAccountHomePath(f.record ? f.record.accountHome : f.accountHome)
  const ctx = { ...codexCtx, currentHome: src ?? a.home }
  return (
    (await evaluateCodexAccountModels(act.managedHomePath, act.lastAuthenticatedAt, ctx)) === 'skip'
  )
}
