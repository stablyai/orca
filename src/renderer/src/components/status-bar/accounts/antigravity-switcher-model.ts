import type { Translate } from '@/i18n/use-translate'
import type { AntigravityAccountState } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  getOptionalEmailAccountInlineLabel,
  getOptionalEmailAccountPrimaryLabel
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
  accountId: string | null
): boolean => !p.usageMetadata?.account || p.usageMetadata.account.id === accountId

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
      const label = getOptionalEmailAccountPrimaryLabel(raw, saved)
      if (id === ids.live) {
        liveInline = getOptionalEmailAccountInlineLabel(raw, saved)
      }
      if (active) {
        activeInline = getOptionalEmailAccountInlineLabel(raw, saved)
      }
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
      const named = raw.email && label !== raw.email ? raw.email : null
      const detail = [named, status].filter(Boolean).join(' · ') || undefined
      return { id, label, detail, active, current, needsReauth, cachedUsage }
    }
  )
  const hasList = state !== null || streamAccounts.length > 0
  const sysActive = ids.selected === null
  const base: AntigravitySwitcherRow[] =
    prof && hasList
      ? [
          {
            id: null,
            label: sys,
            active: sysActive,
            current: sysActive,
            needsReauth: false,
            cachedUsage: null
          },
          ...savedRows
        ]
      : savedRows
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
  const expectedId = ro
    ? null
    : prof
      ? hasList
        ? ids.selected
        : undefined
      : (activeRow?.id ?? (state ? ids.active : undefined))
  const cardProvider = antigravity.usageMetadata?.chatBilledMethod
    ? antigravity
    : activeSignedOut
      ? blankUsage(antigravity)
      : expectedId !== undefined && !antigravityLiveReadingMatchesAccount(antigravity, expectedId)
        ? (activeRow?.cachedUsage ?? blankUsage(antigravity))
        : antigravity
  const firstSignedOut = prof ? rows.findIndex((r) => r.needsReauth) : -1
  return { rows, firstSignedOut, activeRow, activeSignedOut, accountLabel, cardProvider }
}
