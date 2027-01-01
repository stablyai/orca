import { accountDistroKey } from '#shared/agent-accounts/runtime-selection'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  isSameUsageSlot,
  readingSlot
} from '#shared/agent-usage/rate-limits/account-usage-observations'
import { resolveLocalAccountRuntimeTarget } from '#shared/agent-accounts/local-account-runtime'
import { claudeInactiveUsageId } from '#shared/agent-accounts/claude/claude-system-default-usage'
import { getRendererAppPlatform } from '../../../app-shell/platform/renderer-app-platform'
import { translate } from '@/i18n/i18n'
import { getHostRuntimeLabel } from '../../../lib/provider-accounts/account-runtime-label'

export type CodexStatusRuntimeTarget = {
  runtime: 'host' | 'wsl'
  wslDistro: string | null
}

export type CodexStatusSwitchTarget = {
  id: string | null
  /** Full one-line label, e.g. for the details header. */
  label: string
  /** Row title and its secondary line; `detail` holds the workspace or disambiguating ID. */
  name: string
  detail: string | null
  active: boolean
  /** True when the duplicate Codex CLI login row is merged into this saved account row. */
  alsoSystemDefault?: boolean
  /** True when this merged row stands in for an active Codex CLI login (`id: null`). */
  systemDefaultActive?: boolean
  runtimeTarget: CodexStatusRuntimeTarget
}

export type CodexStatusSwitchGroup = {
  key: string
  label: string
  runtimeTarget: CodexStatusRuntimeTarget
  targets: CodexStatusSwitchTarget[]
}

export type ClaudeStatusSwitchTarget = {
  /** Every saved record of this login; the row stands for all of them. */
  identityIds?: string[]
  usageAccountId?: string
  usableAccountId?: string | null
  runsOnSystemDefault?: boolean
  detail?: string
  id: string | null
  label: string
  active: boolean
  runtimeTarget: CodexStatusRuntimeTarget
  /** Set for an account that must be signed in again (or fixed) before it can be selected. */
  disabled?: boolean
  /** Its folder holds no login yet; the switcher offers Sign in on it. */
  needsSignIn?: boolean
  hint?: string | null
}

/** Inactive-usage key: a saved row reads its usable duplicate; System default reads the host login. */
export function claudeRowUsageId(target: ClaudeStatusSwitchTarget): string | null {
  return target.id ? (target.usageAccountId ?? target.id) : claudeInactiveUsageId(target)
}

/** The live reading and the listed account it names; unnamed (older hosts), the active account's. */
export function findLiveUsage<T extends CodexStatusSwitchTarget | ClaudeStatusSwitchTarget>(
  targets: readonly T[] = [],
  live: ProviderRateLimits
): { limits: ProviderRateLimits; target: T | undefined } {
  const stamped = readingSlot(live)
  const slot = stamped?.account
  const limits = stamped?.reading ?? live
  const names = (target: T, accountId: string | null): boolean =>
    isSameUsageSlot(slot, { accountId, ...target.runtimeTarget })
  const matches = targets.filter((target) =>
    slot
      ? names(target, target.id) ||
        ('identityIds' in target && target.identityIds?.some((id) => names(target, id))) ||
        ((('runsOnSystemDefault' in target && target.runsOnSystemDefault) ||
          ('alsoSystemDefault' in target && target.alsoSystemDefault)) &&
          names(target, null))
      : target.active
  )
  const target = live.usageMetadata?.unverifiableOwner
    ? undefined
    : (matches.find((entry) => entry.active) ?? matches[0])
  const meta = live.usageMetadata
  const attempt = meta?.authFailureAccount ?? meta?.attemptedAccount
  if (meta?.readingAccount && attempt && !isSameUsageSlot(meta.readingAccount, attempt)) {
    // The last successful windows belong to the reader, not the failed login.
    return {
      target,
      limits: {
        ...limits,
        status: 'ok',
        error: null,
        rateLimitResetCredits: null,
        usageMetadata: { readingAccount: meta.readingAccount }
      }
    }
  }
  return { limits, target }
}

/** A reset is spent on the host's selected slot, so an offer that names another slot is not its own. */
export function isOfferOfSlot(
  live: ProviderRateLimits,
  accountId: string | null | undefined
): boolean {
  const offered = live.usageMetadata?.readingAccount
  const attempt = live.usageMetadata?.authFailureAccount ?? live.usageMetadata?.attemptedAccount
  if (live.usageMetadata?.unverifiableOwner || (attempt && !isSameUsageSlot(offered, attempt))) {
    return false
  }
  return (
    !offered ||
    (accountId !== undefined &&
      isSameUsageSlot(offered, { accountId, runtime: 'host', wslDistro: null }))
  )
}

export type ClaudeStatusSwitchGroup = {
  key: string
  label: string
  runtimeTarget: CodexStatusRuntimeTarget
  targets: ClaudeStatusSwitchTarget[]
}

export type StatusSwitchGroupOptions = {
  fallbackWslDistro?: string | null
  includeFallbackWsl?: boolean
  hostLabel?: string
}

export type CodexStatusSwitchGroupOptions = StatusSwitchGroupOptions & {
  showDuplicateCliLogin?: boolean
  systemDefaultNeedsSignIn?: boolean
}

export const getCodexStatusWslKey = accountDistroKey

export function getCodexStatusRuntimeLabel(
  target: CodexStatusRuntimeTarget,
  hostLabel = getHostRuntimeLabel()
): string {
  if (target.runtime === 'host') {
    return hostLabel
  }
  return target.wslDistro
    ? `WSL ${target.wslDistro}`
    : translate('auto.components.status.bar.runtimeTargets.wslDefault', 'WSL default')
}

export function getCodexStatusRuntimeKey(target: CodexStatusRuntimeTarget): string {
  return target.runtime === 'host' ? 'host' : `wsl:${getCodexStatusWslKey(target.wslDistro)}`
}

export function toCodexStatusRuntimeTarget(
  target: RateLimitRuntimeTarget | undefined
): CodexStatusRuntimeTarget {
  if (target?.runtime === 'wsl') {
    return { runtime: 'wsl', wslDistro: target.wslDistro }
  }
  return { runtime: 'host', wslDistro: null }
}

type RuntimeSettings = Parameters<typeof resolveLocalAccountRuntimeTarget>[0]

export function getStatusBarPreferredWslDistro(
  settings: RuntimeSettings | null | undefined,
  wslDistros: string[],
  platform: NodeJS.Platform = getRendererAppPlatform()
): string | null {
  if (settings) {
    const target = resolveLocalAccountRuntimeTarget(settings, platform)
    if (target.runtime === 'wsl' && target.wslDistro) {
      return target.wslDistro
    }
  }
  return wslDistros.length === 1 ? wslDistros[0] : null
}

export function shouldIncludeSettingsWslRuntime(
  settings: RuntimeSettings | null | undefined
): boolean {
  if (!settings) {
    return false
  }
  // Why: the fallback group must match the concrete runtime used for account polling.
  return resolveLocalAccountRuntimeTarget(settings, getRendererAppPlatform()).runtime === 'wsl'
}
