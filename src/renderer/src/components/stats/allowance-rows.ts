import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits,
  RateLimitState
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hostSystemDefaultUsageId } from '../../../../shared/agent-accounts/host-system-default-usage'
import type { OwnerUsageRateLimits } from '../status-bar/usage/use-owner-usage-rate-limits'
import {
  buildClaudeStatusSwitchGroups,
  getClaudeStatusRuntimeKey,
  normalizeClaudeStatusRuntimeTarget,
  resolveClaudeStatusAccountState
} from '../status-bar/accounts/status-bar-claude-accounts'
import {
  buildCodexStatusSwitchGroups,
  normalizeCodexStatusRuntimeTarget,
  resolveCodexStatusAccountState
} from '../status-bar/accounts/status-bar-codex-accounts'
import {
  claudeRowUsageId,
  getCodexStatusRuntimeKey
} from '../status-bar/accounts/status-bar-runtime-targets'

type Allowance = {
  key: string
  provider: string
  label?: string
  active?: boolean
  limits: ProviderRateLimits | null
}

function addGoogleAccounts(
  rows: Allowance[],
  accounts: readonly AntigravityAccountUsage[],
  live: ProviderRateLimits | null
): void {
  for (const account of accounts) {
    rows.push({
      key: 'antigravity/' + account.accountId,
      provider: 'antigravity',
      label: account.displayName || account.email || undefined,
      active: account.active,
      limits: account.active ? (live ?? account.rateLimits) : account.rateLimits
    })
  }
}

function providerReadings(state: RateLimitState): ProviderRateLimits[] {
  return Object.values(state).filter(
    (value): value is ProviderRateLimits =>
      value !== null && typeof value === 'object' && 'provider' in value && 'status' in value
  )
}

export function allowanceRows(
  owner: OwnerUsageRateLimits,
  settings: GlobalSettings | null
): Allowance[] {
  if (!owner.owner || owner.remoteUnreachable) return []
  const state = owner.rateLimits
  const rows: Allowance[] = []
  const remote = owner.remoteOwner && !owner.owner?.wslHostDistro
  const roster = remote ? owner.accounts : null
  const empty = { accounts: [], activeAccountId: null }
  const claude = remote ? roster?.claude : resolveClaudeStatusAccountState(settings, empty, null)
  const codex = remote ? roster?.codex : resolveCodexStatusAccountState(settings, empty, null)

  for (const provider of ['claude', 'codex'] as const) {
    const live = state[provider]
    const before = rows.length
    if (!live?.usageMetadata?.unverifiableOwner && !roster?.failedProviders?.includes(provider)) {
      const targets =
        provider === 'claude' && claude
          ? buildClaudeStatusSwitchGroups(claude, state.claudeTarget)
              .find(
                (group) =>
                  group.key ===
                  getClaudeStatusRuntimeKey(
                    normalizeClaudeStatusRuntimeTarget(claude, state.claudeTarget)
                  )
              )
              ?.targets.map((target) => ({ ...target, usageId: claudeRowUsageId(target) }))
          : provider === 'codex' && codex
            ? buildCodexStatusSwitchGroups(codex, state.codexTarget)
                .find(
                  (group) =>
                    group.key ===
                    getCodexStatusRuntimeKey(
                      normalizeCodexStatusRuntimeTarget(codex, state.codexTarget)
                    )
                )
                ?.targets.map((target) => ({
                  ...target,
                  usageId: target.id ?? hostSystemDefaultUsageId('codex', target.runtimeTarget)
                }))
            : undefined
      const inactive =
        provider === 'claude' ? state.inactiveClaudeAccounts : state.inactiveCodexAccounts
      for (const target of targets ?? []) {
        const preview = inactive.find((entry) => entry.accountId === target.usageId)
        const source = live?.usageMetadata?.readingAccount
        const matches =
          !source || source.accountId === target.id || source.accountId === target.usageId
        if (!target.id && !preview && !(target.active && live)) continue
        rows.push({
          provider,
          key: provider + '/' + (target.id ?? 'default'),
          label: target.label,
          active: target.active,
          limits: target.active ? (matches ? live : null) : (preview?.rateLimits ?? null)
        })
      }
    }
    if (live && !rows.slice(before).some((row) => row.active)) {
      rows.push({ provider, key: provider, limits: live })
    }
  }

  const readings = providerReadings(state)
  const google = state.antigravity
  const accounts: readonly AntigravityAccountUsage[] = google?.usageMetadata?.unverifiableOwner
    ? []
    : (state.antigravityAccounts ?? [])
  addGoogleAccounts(rows, accounts, google ?? null)
  for (const limits of readings) {
    if (limits.provider === 'claude' || limits.provider === 'codex') continue
    if (limits === google && accounts.some((account) => account.active)) continue
    rows.push({ provider: limits.provider, key: limits.provider, limits })
  }
  if (!state.cursor) {
    rows.push({ provider: 'cursor', key: 'cursor', limits: null })
  }
  if (!google && !accounts.length) {
    rows.push({ provider: 'antigravity', key: 'antigravity', limits: null })
  }
  if (!state.gemini) {
    rows.push({ provider: 'gemini', key: 'gemini', limits: null })
  }
  return rows
}
