import type { Translate } from '@/i18n/use-translate'
import type { AntigravityAccountState } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  getOptionalEmailAccountInlineLabel as inlineLabel,
  getOptionalEmailAccountPrimaryLabel as primaryLabel
} from '../../../../../shared/agent-accounts/managed-account-display-names'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { antigravityChatBillingSource } from '@/components/provider-accounts/antigravity-chat-billing-words'
import { formatTimeAgo } from '../usage/provider-usage-labels'

export type AntigravitySwitcherRow = {
  id: string | null
  label: string
  detail?: string
  active: boolean
  current: boolean
  needsReauth: boolean
  cachedUsage: ProviderRateLimits | null
}

export function scanAntigravityStreamAccounts(list: readonly AntigravityAccountUsage[]) {
  let activeId: string | null = null
  let selectedId: string | null = null
  let hasReauth = false
  for (const a of list) {
    activeId ??= a.active ? a.accountId : null
    selectedId ??= a.selected ? a.accountId : null
    hasReauth ||= a.needsReauth === true
  }
  return { activeId, selectedId, hasReauth }
}

/** True when the live reading lacks attribution or explicitly matches `accountId` (null = System default). */
export const antigravityLiveReadingMatchesAccount = (
  p: ProviderRateLimits,
  id: string | null
): boolean => !p.usageMetadata?.account || p.usageMetadata.account.id === id

const blankUsage = (p: ProviderRateLimits): ProviderRateLimits => ({
  provider: p.provider,
  session: null,
  weekly: null,
  buckets: [],
  updatedAt: 0,
  error: null,
  status: 'idle',
  usageMetadata: p.usageMetadata?.unverifiableOwner ? { unverifiableOwner: true } : undefined
})

export function buildAntigravitySwitcherModel(
  state: AntigravityAccountState | null,
  streamAccounts: readonly AntigravityAccountUsage[],
  ids: { active: string | null; selected: string | null; live: string | null },
  antigravity: ProviderRateLimits,
  flags: { profileMode: boolean; readOnlySystemDefault: boolean; launchesUse: string | null },
  t: Translate
) {
  const { profileMode: prof, readOnlySystemDefault: ro, launchesUse } = flags
  const sys = t('auto.components.status.bar.StatusBar.c676918adc', 'System default')
  const cached = state && !ro ? new Map(streamAccounts.map((a) => [a.accountId, a])) : null
  const saved = t('accounts.antigravity.saved', 'Saved Google account')
  let liveInline: string | undefined
  let activeInline: string | undefined
  const savedRows: AntigravitySwitcherRow[] = (ro ? [] : (state?.accounts ?? streamAccounts)).map(
    (raw) => {
      const id = 'id' in raw ? raw.id : raw.accountId
      const needsReauth = prof && raw.needsReauth === true
      const active = prof ? ids.selected === id : ids.active === id
      const current = prof ? active : active && (ids.selected === null || ids.selected === id)
      const cachedUsage = needsReauth
        ? null
        : ((cached ? cached.get(id)?.rateLimits : 'rateLimits' in raw ? raw.rateLimits : null) ??
          null)
      const label = primaryLabel(raw, saved)
      liveInline = id === ids.live ? inlineLabel(raw, saved) : liveInline
      activeInline = active ? inlineLabel(raw, saved) : activeInline
      const status = needsReauth
        ? null
        : id === launchesUse
          ? t('accounts.antigravity.launchesUse', 'New agy launches use this account')
          : launchesUse && active
            ? t('accounts.antigravity.loginNow', "agy's login right now")
            : !active && cachedUsage?.updatedAt
              ? t('accounts.antigravity.lastReadAgo', 'Last read {{time}}', {
                  time: formatTimeAgo(cachedUsage.updatedAt, t)
                })
              : null
      const detail =
        [raw.email !== label && raw.email, status].filter(Boolean).join(' · ') || undefined
      return { id, label, detail, active, current, needsReauth, cachedUsage }
    }
  )
  const hasList = state !== null || streamAccounts.length > 0
  const sysActive = ids.selected === null
  const sysRow: AntigravitySwitcherRow = {
    id: null,
    label: sys,
    active: sysActive,
    current: sysActive,
    needsReauth: false,
    cachedUsage: null
  }
  const base = prof && hasList ? [sysRow, ...savedRows] : savedRows
  const rows = prof
    ? [...base.filter((r) => !r.needsReauth), ...base.filter((r) => r.needsReauth)]
    : base
  const activeRow = rows.find((r) => r.active)
  const billing = antigravityChatBillingSource(antigravity.usageMetadata?.chatBilledMethod, t)?.name
  const fallback = liveInline ?? antigravity.usageMetadata?.account?.email
  const accountLabel =
    billing ??
    (ro
      ? sys
      : prof
        ? ((sysActive ? sys : activeInline) ?? fallback)
        : (fallback ?? activeInline ?? state?.currentAccount?.email)) ??
    undefined
  const activeSignedOut = Boolean(prof && activeRow?.needsReauth && activeRow.id !== null)
  const expectedId = ro ? null : prof && hasList ? ids.selected : undefined
  const useLive =
    Boolean(antigravity.usageMetadata?.chatBilledMethod) ||
    (!activeSignedOut &&
      (expectedId === undefined || antigravityLiveReadingMatchesAccount(antigravity, expectedId)))
  const cardProvider = useLive
    ? antigravity
    : (!activeSignedOut && activeRow?.cachedUsage) || blankUsage(antigravity)
  const firstSignedOut = prof ? rows.findIndex((r) => r.needsReauth) : -1
  return { rows, firstSignedOut, activeRow, activeSignedOut, accountLabel, cardProvider }
}
