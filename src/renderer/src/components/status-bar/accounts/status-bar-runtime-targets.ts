import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  isSameUsageSlot,
  readingSlot
} from '#shared/agent-usage/rate-limits/account-usage-observations'
import { resolveLocalAccountRuntimeTarget } from '../../../../../shared/agent-accounts/local-account-runtime'
import { claudeInactiveUsageId } from '../../../../../shared/agent-accounts/claude/claude-system-default-usage'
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
  /** The part of `detail` the account list keeps in sight. */
  note?: string | null
  email?: string
  lastAuthenticatedAt?: number
  active: boolean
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
  /** The part of `detail` the account list keeps in sight. */
  note?: string | null
  email?: string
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
  const { account: slot, reading: limits } = readingSlot(live) ?? { reading: live }
  const names = (target: T, accountId: string | null | undefined): boolean => {
    // A default distro that only one side names is not a mismatch.
    const wslDistro = target.runtimeTarget.wslDistro ?? slot?.wslDistro ?? 'default'
    return (
      accountId !== undefined &&
      isSameUsageSlot(
        { ...target.runtimeTarget, accountId, wslDistro },
        slot && { ...slot, wslDistro: slot.wslDistro ?? wslDistro }
      )
    )
  }
  const matches = targets.filter((target) =>
    slot
      ? names(target, target.id) ||
        ('identityIds' in target && target.identityIds?.some((id) => names(target, id))) ||
        ('runsOnSystemDefault' in target && names(target, null))
      : target.active
  )
  return { limits, target: matches.find((target) => target.active) ?? matches[0] }
}

/** A reset is spent on the host's selected slot, so an offer that names another slot is not its own. */
export function isOfferOfSlot(live: ProviderRateLimits, accountId: string | null): boolean {
  const offered = readingSlot(live)?.account
  return !offered || isSameUsageSlot(offered, { accountId, runtime: 'host', wslDistro: null })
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

export function getCodexStatusWslKey(wslDistro: string | null | undefined): string {
  const trimmed = wslDistro?.trim()
  return trimmed ? trimmed : '__default__'
}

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
