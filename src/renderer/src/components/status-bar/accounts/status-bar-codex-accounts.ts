import { resolveRuntimeSelection } from '#shared/agent-accounts/runtime-selection'
import { resolveCodexCliLoginDuplicateDisplay } from '#shared/agent-accounts/codex/codex-cli-login-duplicate'
import {
  getManagedAccountDisplayName,
  getManagedAccountPrimaryLabel
} from '../../../../../shared/agent-accounts/managed-account-display-names'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { CodexRateLimitAccountsState } from '../../../../../shared/agent-accounts/managed-account-types'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexUsageSignInRequired } from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import { translate } from '@/i18n/i18n'
import {
  getCodexAccountDisplayDetail,
  getCodexAccountDisplayLabel
} from '../../../../../shared/agent-accounts/codex-account-display-label'
import {
  getCodexStatusRuntimeKey,
  getCodexStatusRuntimeLabel,
  getCodexStatusWslKey,
  type CodexStatusRuntimeTarget,
  type CodexStatusSwitchGroup,
  type CodexStatusSwitchGroupOptions,
  type CodexStatusSwitchTarget
} from './status-bar-runtime-targets'

type CodexStatusAccount = CodexRateLimitAccountsState['accounts'][number]

function getSingleConcreteCodexWslDistro(state: CodexRateLimitAccountsState): string | null {
  const distros = new Map<string, string>()
  for (const [name, accountId] of Object.entries(state.activeAccountIdsByRuntime?.wsl ?? {})) {
    const key = getCodexStatusWslKey(name)
    if (accountId && key !== '__default__' && !distros.has(key)) {
      distros.set(key, name.trim())
    }
  }
  for (const account of state.accounts) {
    const key = getCodexStatusWslKey(account.wslDistro)
    if (account.managedHomeRuntime === 'wsl' && key !== '__default__' && !distros.has(key)) {
      distros.set(key, account.wslDistro!.trim())
    }
  }
  return distros.size === 1 ? Array.from(distros.values())[0] : null
}

export function normalizeCodexStatusRuntimeTarget(
  state: CodexRateLimitAccountsState,
  target: CodexStatusRuntimeTarget
): CodexStatusRuntimeTarget {
  if (target.runtime !== 'wsl' || target.wslDistro) {
    return target
  }
  const concreteDistro = getSingleConcreteCodexWslDistro(state)
  return concreteDistro ? { runtime: 'wsl', wslDistro: concreteDistro } : target
}

export function getCodexStatusSelection(
  state: Pick<CodexRateLimitAccountsState, 'activeAccountId' | 'activeAccountIdsByRuntime'>,
  target: CodexStatusRuntimeTarget
): string | null | undefined {
  const selection = state.activeAccountIdsByRuntime
  if (target.runtime === 'host') {
    return selection?.host ?? state.activeAccountId ?? null
  }
  const result = resolveRuntimeSelection(selection ?? { host: null, wsl: {} }, target)
  return result.kind === 'selected' ? result.accountId : undefined
}

export function getCodexStatusActiveId(
  state: Pick<CodexRateLimitAccountsState, 'activeAccountId' | 'activeAccountIdsByRuntime'>,
  target: CodexStatusRuntimeTarget
): string | null {
  return getCodexStatusSelection(state, target) ?? null
}

export function scopeCodexAuthFailure(
  limits: ProviderRateLimits,
  activeAccountId: string | null
): ProviderRateLimits {
  const account = limits.usageMetadata?.authFailureAccount
  // Settings and usage can arrive separately during an account switch.
  if (
    account &&
    account.accountId !== activeAccountId &&
    limits.status === 'error' &&
    isCodexUsageSignInRequired(limits)
  ) {
    return {
      provider: 'codex',
      session: null,
      weekly: null,
      updatedAt: 0,
      status: 'fetching',
      error: null
    }
  }
  return limits
}

function getCodexStatusAccountsForTarget(
  state: CodexRateLimitAccountsState,
  target: CodexStatusRuntimeTarget
): CodexStatusAccount[] {
  if (target.runtime === 'host') {
    return state.accounts.filter((account) => account.managedHomeRuntime !== 'wsl')
  }
  return state.accounts.filter(
    (account) =>
      account.managedHomeRuntime === 'wsl' &&
      getCodexStatusWslKey(account.wslDistro) === getCodexStatusWslKey(target.wslDistro)
  )
}

function buildCodexStatusGroupTargets(
  state: CodexRateLimitAccountsState,
  target: CodexStatusRuntimeTarget,
  options: CodexStatusSwitchGroupOptions
): CodexStatusSwitchTarget[] {
  const activeId = getCodexStatusSelection(state, target)
  const accountsForTarget = getCodexStatusAccountsForTarget(state, target)
  const systemDefaultLabel = cliLoginLabel('codex', translate)
  const duplicate = resolveCodexCliLoginDuplicateDisplay({
    runtime: target.runtime,
    systemDefault: state.systemDefault,
    accounts: accountsForTarget,
    activeAccountId: activeId,
    systemDefaultNeedsSignIn: options.systemDefaultNeedsSignIn,
    showDuplicate: options.showDuplicateCliLogin === true
  })
  const savedTargets: CodexStatusSwitchTarget[] = accountsForTarget.map((account) => {
    const alsoSystemDefault = duplicate.mergedIntoSavedAccountId === account.id
    const systemDefaultActive = alsoSystemDefault && activeId === null
    return {
      id: account.id,
      label: getCodexAccountDisplayLabel(account, accountsForTarget),
      name: getManagedAccountPrimaryLabel(account),
      detail:
        [
          account.displayName ? account.email : null,
          getCodexAccountDisplayDetail(account, accountsForTarget)
        ]
          .filter(Boolean)
          .join(' · ') || null,
      active: account.id === activeId || systemDefaultActive,
      ...(alsoSystemDefault ? { alsoSystemDefault: true } : {}),
      ...(systemDefaultActive ? { systemDefaultActive: true } : {}),
      runtimeTarget: target
    }
  })
  if (duplicate.hideSystemDefaultRow) {
    return savedTargets
  }
  return [
    {
      id: null,
      label: systemDefaultLabel,
      name: systemDefaultLabel,
      detail: null,
      active: activeId === null,
      runtimeTarget: target
    },
    ...savedTargets
  ]
}

export function buildCodexStatusSwitchGroups(
  state: CodexRateLimitAccountsState,
  currentTarget: CodexStatusRuntimeTarget,
  options: CodexStatusSwitchGroupOptions = {}
): CodexStatusSwitchGroup[] {
  const groups: CodexStatusSwitchGroup[] = []
  const normalizedCurrentTarget = normalizeCodexStatusRuntimeTarget(state, currentTarget)
  const makeGroup = (target: CodexStatusRuntimeTarget): CodexStatusSwitchGroup => ({
    key: getCodexStatusRuntimeKey(target),
    label: getCodexStatusRuntimeLabel(target, options.hostLabel),
    runtimeTarget: target,
    targets: buildCodexStatusGroupTargets(state, target, options)
  })

  groups.push(makeGroup({ runtime: 'host', wslDistro: null }))

  const wslDistros = new Map<string, string | null>()
  const addWslDistro = (raw: string | null | undefined, preferSpelling = true) => {
    const key = getCodexStatusWslKey(raw)
    const trimmed = raw?.trim()
    const spelling = preferSpelling && key !== '__default__' && trimmed ? trimmed : null
    if (!wslDistros.has(key) || (wslDistros.get(key) === null && spelling !== null)) {
      wslDistros.set(key, spelling)
    }
  }
  for (const account of state.accounts) {
    if (account.managedHomeRuntime === 'wsl') {
      addWslDistro(account.wslDistro)
    }
  }
  for (const name of Object.keys(state.activeAccountIdsByRuntime?.wsl ?? {})) {
    addWslDistro(name)
  }
  if (options.includeFallbackWsl) {
    addWslDistro(options.fallbackWslDistro)
  }
  if (normalizedCurrentTarget.runtime === 'wsl') {
    addWslDistro(normalizedCurrentTarget.wslDistro, false)
  }
  if (currentTarget.runtime === 'wsl' && currentTarget.wslDistro === null) {
    const concreteDistro = getSingleConcreteCodexWslDistro(state)
    if (concreteDistro) {
      wslDistros.delete('__default__')
    }
  }

  for (const key of Array.from(wslDistros.keys()).sort((a, b) => {
    if (a === '__default__') {
      return -1
    }
    if (b === '__default__') {
      return 1
    }
    return a.localeCompare(b)
  })) {
    const preferredDistro = wslDistros.get(key) ?? null
    const wslDistro =
      currentTarget.wslDistro && getCodexStatusWslKey(currentTarget.wslDistro) === key
        ? currentTarget.wslDistro
        : key === '__default__'
          ? null
          : (preferredDistro ?? key)
    const group = makeGroup({ runtime: 'wsl', wslDistro })
    if (preferredDistro && wslDistro) {
      group.label = getCodexStatusRuntimeLabel({ runtime: 'wsl', wslDistro: preferredDistro })
    }
    groups.push(group)
  }

  return groups
}

export type CodexStatusAccountSettings = Pick<
  GlobalSettings,
  | 'codexManagedAccounts'
  | 'activeCodexManagedAccountId'
  | 'activeCodexManagedAccountIdsByRuntime'
  | 'managedAccountDisplayNames'
>

function withCodexDisplayName(
  settings: CodexStatusAccountSettings,
  accountId: string
): { displayName?: string } {
  const displayName = getManagedAccountDisplayName(
    settings.managedAccountDisplayNames,
    'codex',
    accountId
  )
  return displayName ? { displayName } : {}
}

function getCodexStatusAccountsFromSettings(
  settings: CodexStatusAccountSettings | null | undefined,
  runtimeState: CodexRateLimitAccountsState
): CodexRateLimitAccountsState | null {
  if (!settings) {
    return null
  }
  return {
    // Keep live ~/.codex identity from the host roster alongside fresh settings selection.
    ...(runtimeState.systemDefault ? { systemDefault: runtimeState.systemDefault } : {}),
    accounts: settings.codexManagedAccounts
      .map((account) => ({
        id: account.id,
        email: account.email,
        ...withCodexDisplayName(settings, account.id),
        managedHomeRuntime: account.managedHomeRuntime ?? 'host',
        wslDistro: account.wslDistro ?? null,
        providerAccountId: account.providerAccountId ?? null,
        workspaceLabel: account.workspaceLabel ?? null,
        workspaceAccountId: account.workspaceAccountId ?? null,
        createdAt: account.createdAt,
        updatedAt: account.updatedAt,
        lastAuthenticatedAt: account.lastAuthenticatedAt
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt),
    activeAccountId:
      settings.activeCodexManagedAccountIdsByRuntime?.host ??
      settings.activeCodexManagedAccountId ??
      null,
    activeAccountIdsByRuntime: {
      host:
        settings.activeCodexManagedAccountIdsByRuntime?.host ??
        settings.activeCodexManagedAccountId ??
        null,
      wsl: { ...settings.activeCodexManagedAccountIdsByRuntime?.wsl }
    }
  }
}

/** `ownerEnvironmentId` is the server owning the shown accounts; `null` is this desktop. */
export function resolveCodexStatusAccountState(
  settings: CodexStatusAccountSettings | null | undefined,
  runtimeState: CodexRateLimitAccountsState,
  ownerEnvironmentId: string | null
): CodexRateLimitAccountsState {
  if (ownerEnvironmentId) {
    return runtimeState
  }
  return getCodexStatusAccountsFromSettings(settings, runtimeState) ?? runtimeState
}
