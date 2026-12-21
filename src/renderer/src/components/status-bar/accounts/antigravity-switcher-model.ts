import type { Translate } from '@/i18n/use-translate'
import type { AntigravityAccountState as AgyState } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import * as DN from '../../../../../shared/agent-accounts/managed-account-display-names'
import type * as RL from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { antigravityChatBillingSource as billingSource } from '@/components/provider-accounts/antigravity-chat-billing-words'
import { formatTimeAgo } from '../usage/provider-usage-labels'

type AgyUsage = RL.AntigravityAccountUsage
type Limits = RL.ProviderRateLimits

export type AntigravitySwitcherRow = {
  id: string | null
  label: string
  detail?: string
  active: boolean
  current: boolean
  needsReauth: boolean
  cachedUsage: Limits | null
}
export function scanAntigravityStreamAccounts(list: readonly AgyUsage[]) {
  let [activeId, selectedId]: (string | null)[] = [null, null]
  let hasReauth = false
  for (const a of list) {
    activeId ??= a.active ? a.accountId : null
    selectedId ??= a.selected ? a.accountId : null
    hasReauth ||= a.needsReauth === true
  }
  return { activeId, selectedId, hasReauth }
}
export const antigravityLiveReadingMatchesAccount = (p: Limits, id: string | null): boolean =>
  !p.usageMetadata?.account || p.usageMetadata.account.id === id
const B0 = { session: null, weekly: null, updatedAt: 0, error: null } as const
const blankUsage = (p: Limits): Limits => {
  const usageMetadata = p.usageMetadata?.unverifiableOwner ? { unverifiableOwner: true } : undefined
  return { ...B0, buckets: [], status: 'idle', provider: p.provider, usageMetadata }
}
type Ids = { active: string | null; selected: string | null; live: string | null }
type Flags = { profileMode: boolean; readOnlySystemDefault: boolean; launchesUse: string | null }
export function buildAntigravitySwitcherModel(
  state: AgyState | null,
  stream: readonly AgyUsage[],
  ids: Ids,
  agy: Limits,
  flags: Flags,
  t: Translate
) {
  const { profileMode: prof, readOnlySystemDefault: ro, launchesUse } = flags
  const sys = t('auto.components.status.bar.StatusBar.c676918adc', 'System default')
  const cached = state && !ro ? new Map(stream.map((a) => [a.accountId, a])) : null
  const saved = t('accounts.antigravity.saved', 'Saved Google account')
  let [liveInline, activeInline]: (string | undefined)[] = [undefined, undefined]
  const savedRows: AntigravitySwitcherRow[] = (ro ? [] : (state?.accounts ?? stream)).map((raw) => {
    const id = 'id' in raw ? raw.id : raw.accountId
    const needsReauth = prof && raw.needsReauth === true
    const active = prof ? ids.selected === id : ids.active === id
    const current = prof ? active : active && (ids.selected === null || ids.selected === id)
    const rl = cached ? cached.get(id)?.rateLimits : 'rateLimits' in raw ? raw.rateLimits : null
    const cachedUsage = needsReauth ? null : (rl ?? null)
    const label = DN.getOptionalEmailAccountPrimaryLabel(raw, saved)
    liveInline = id === ids.live ? DN.getOptionalEmailAccountInlineLabel(raw, saved) : liveInline
    activeInline = active ? DN.getOptionalEmailAccountInlineLabel(raw, saved) : activeInline
    const ago = cachedUsage?.updatedAt ? formatTimeAgo(cachedUsage.updatedAt, t) : null
    const note = needsReauth
      ? null
      : id === launchesUse
        ? t('accounts.antigravity.launchesUse', 'New agy launches use this account')
        : launchesUse && active
          ? t('accounts.antigravity.loginNow', "agy's login right now")
          : !active && ago
            ? t('accounts.antigravity.lastReadAgo', 'Last read {{time}}', { time: ago })
            : null
    const d = [raw.email !== label && raw.email, note].filter(Boolean).join(' · ')
    return { id, label, detail: d || undefined, active, current, needsReauth, cachedUsage }
  })
  const [hasList, sysActive] = [state !== null || stream.length > 0, ids.selected === null]
  const r0 = { id: null, label: sys, active: sysActive, current: sysActive, needsReauth: false }
  const base = prof && hasList ? [{ ...r0, cachedUsage: null }, ...savedRows] : savedRows
  const okRows = base.filter((r) => !r.needsReauth)
  const rows = prof ? [...okRows, ...base.filter((r) => r.needsReauth)] : base
  const activeRow = rows.find((r) => r.active)
  const billed = agy.usageMetadata?.chatBilledMethod
  const fb = liveInline ?? agy.usageMetadata?.account?.email
  const pLbl = (sysActive ? sys : activeInline) ?? fb
  const lbl = ro ? sys : prof ? pLbl : (fb ?? activeInline ?? state?.currentAccount?.email)
  const accountLabel = (billingSource(billed, t)?.name ?? lbl) || undefined
  const activeSignedOut = Boolean(prof && activeRow?.needsReauth && activeRow.id !== null)
  const expId = ro ? null : prof && hasList ? ids.selected : undefined
  const ok = expId === undefined || antigravityLiveReadingMatchesAccount(agy, expId)
  const fbCard = (!activeSignedOut && activeRow?.cachedUsage) || blankUsage(agy)
  const cardProvider = Boolean(billed) || (!activeSignedOut && ok) ? agy : fbCard
  const firstSignedOut = prof ? rows.findIndex((r) => r.needsReauth) : -1
  return { rows, firstSignedOut, activeRow, activeSignedOut, accountLabel, cardProvider }
}
