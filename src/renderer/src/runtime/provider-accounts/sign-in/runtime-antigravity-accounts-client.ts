import type { AntigravityChatAuthConfig } from '../../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import {
  ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS,
  type AntigravityAccountSelectResult,
  type AntigravityAccountState,
  type AntigravityChatSignInIntent,
  type AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { ClaudeAccountSwitchRunningSessions } from '../../../../../shared/agent-accounts/claude/claude-account-switch-settings'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
  ANTIGRAVITY_RUNNING_TERMINALS_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_SIGN_IN_INTENT_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_AUTH_CONFIG_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_AUTH_DETECT_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_KEY_AND_ADC_AUTH_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY,
  ANTIGRAVITY_LOGIN_CHANGES_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { RuntimeRpcSuccess } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { resolveDefaultWslSelectDistro } from './resolve-default-wsl-select-distro'
import type {
  AntigravityChatApiKeyStatus,
  AntigravityChatAuthDetection
} from '../../../../../shared/rpc-contract/accounts/antigravity-accounts-params'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  assertRuntimeEnvironmentCapability,
  runtimeEnvironmentSupportsCapability
} from '../../rpc/compatibility/runtime-capability-proof'
import { callRuntimeRpc, callRuntimeRpcResponse } from '../../rpc/calls/runtime-rpc-call'
import { readAgyListState } from './agy-account-list-store'
import { collectPinnedDistros } from './pinned-wsl-distros'
import { clearWslAntigravityCache } from '../observations/wsl-antigravity-owner-usage-store'
import {
  subscribeRuntimeRpc,
  type RuntimeRpcSubscriptionHandlers
} from '../../rpc/subscriptions/runtime-rpc-subscribe'

export const ANTIGRAVITY_LIST_TIMEOUT_MS = 20_000

export type CallAntigravityAccountsOptions = {
  usageMenu?: boolean
  timeoutMs?: number
  /** Section-originated Lists only: invalidate the WSL distro usage cache after listing. */
  invalidateWslCache?: boolean
  /** Background Lists only: drop stale WSL attribution without forcing a new probe. */
  dropWslCache?: boolean
  /** Concrete distro a forced invalidation targets, overriding the distro this List resolves. */
  invalidateWslDistro?: string
  /** Concrete distros a forced invalidation targets, overriding the distro this List resolves. */
  invalidateWslDistros?: readonly string[]
  /** Distro an earlier coalesced read already force-invalidated; skip repeating it for that distro. */
  invalidateConsumedDistro?: string
  /** Distros an earlier coalesced read already force-invalidated; skip repeating them for those distros. */
  invalidateConsumedDistros?: readonly string[]
  /** Distro an earlier coalesced read already dropped/invalidated; skip repeating the drop for it. */
  dropConsumedDistro?: string
}

export async function callAntigravityAccounts(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  /** `ReadCurrent` only where a List answered `currentAccount.unread`, so the host has it. */
  action: 'List' | 'ReadCurrent' | 'AddCurrent' | 'Select' | 'Remove',
  accountId?: string,
  options?: CallAntigravityAccountsOptions
): Promise<AntigravityAccountState> {
  if (owner.kind === 'environment') {
    await assertRuntimeEnvironmentCapability(
      owner.environmentId,
      ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
      'This execution host does not support native Antigravity Accounts yet. Update Orca on that host.'
    )
  }
  const sendUsageMenu =
    action === 'List' &&
    options?.usageMenu === true &&
    owner.kind === 'local' &&
    target.runtime === 'host' &&
    !isWebClientLocation()
  const listTimeoutMs =
    options?.timeoutMs !== undefined
      ? Math.min(ANTIGRAVITY_LIST_TIMEOUT_MS, Math.max(1, options.timeoutMs))
      : ANTIGRAVITY_LIST_TIMEOUT_MS
  const result = await callRuntimeRpc<AntigravityAccountState>(
    owner,
    `accounts.antigravity${action}`,
    action === 'Select' || action === 'Remove'
      ? { target, accountId }
      : sendUsageMenu
        ? { ...target, usageMenu: true as const }
        : target,
    // Every action but List may wait on the keychain dialog that reading agy's login can raise.
    { timeoutMs: action === 'List' ? listTimeoutMs : ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS }
  )
  const forceWslClear =
    action === 'Select' ||
    action === 'AddCurrent' ||
    action === 'Remove' ||
    (action === 'List' && options?.invalidateWslCache === true)
  const dropWslClear =
    action === 'List' && options?.dropWslCache === true && options?.invalidateWslCache !== true
  if (owner.kind === 'local' && target.runtime === 'wsl' && (forceWslClear || dropWslClear)) {
    const resolvedDistro = target.wslDistro?.trim() || result.resolvedWslDistro?.trim() || null
    const isConsumed = (distro: string, consumed: string | undefined): boolean =>
      Boolean(consumed?.trim() && consumed.trim().toLowerCase() === distro.toLowerCase())
    if (forceWslClear) {
      const pinned = collectPinnedDistros(
        options?.invalidateWslDistro,
        options?.invalidateWslDistros
      )
      const targets = pinned.size > 0 ? [...pinned] : resolvedDistro ? [resolvedDistro] : []
      const consumed = collectPinnedDistros(
        options?.invalidateConsumedDistro,
        options?.invalidateConsumedDistros
      )
      for (const distro of targets) {
        if (![...consumed].some((existing) => existing.toLowerCase() === distro.toLowerCase())) {
          clearWslAntigravityCache(distro, true)
        }
      }
    } else if (resolvedDistro && !isConsumed(resolvedDistro, options?.dropConsumedDistro)) {
      clearWslAntigravityCache(resolvedDistro, false)
    }
  }
  return result
}

export {
  renameAntigravityAccount,
  reorderAntigravityAccounts
} from './runtime-antigravity-account-edit-client'

/** Concrete target for a local default-distro WSL mutation, from a preflight List. */
export async function resolveConcreteAntigravityTarget(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget
): Promise<AntigravityAccountTarget> {
  if (owner.kind === 'local' && target.runtime === 'wsl' && !target.wslDistro?.trim()) {
    const distro = await resolveDefaultWslSelectDistro(
      callAntigravityAccounts(owner, target, 'List')
    )
    return { ...target, wslDistro: distro }
  }
  return target
}

/** Selects a saved account. This desktop window restarts its own agy terminals, so its host only
 *  lists them; any other client hands the host its own choice for the host's terminals. */
export async function selectAntigravityAccount(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  accountId: string,
  runningSessions: ClaudeAccountSwitchRunningSessions
): Promise<AntigravityAccountSelectResult> {
  if (owner.kind === 'environment') {
    await assertRuntimeEnvironmentCapability(
      owner.environmentId,
      ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
      'This execution host does not support native Antigravity Accounts yet. Update Orca on that host.'
    )
  }
  const terminals =
    owner.kind === 'local' && !isWebClientLocation()
      ? { movesRunningSessions: true as const }
      : { runningSessions }
  const selectTarget = await resolveConcreteAntigravityTarget(owner, target)
  let resolvedDistro: string | null =
    selectTarget.runtime === 'wsl' ? selectTarget.wslDistro?.trim() || null : null
  try {
    const result = await callRuntimeRpc<AntigravityAccountSelectResult>(
      owner,
      'accounts.antigravitySelect',
      { target: selectTarget, accountId, ...terminals },
      {
        timeoutMs: ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS,
        // Older hosts reject a switch that says what to do with running terminals.
        paramsForStatus: (status) =>
          owner.kind === 'local' ||
          status?.capabilities?.includes(ANTIGRAVITY_RUNNING_TERMINALS_RUNTIME_CAPABILITY)
            ? { target: selectTarget, accountId, ...terminals }
            : { target: selectTarget, accountId }
      }
    )
    resolvedDistro = resolvedDistro || result.resolvedWslDistro?.trim() || null
    return result
  } finally {
    // Invalidate even if a post-write check failed so stale account A quota never stays pinned.
    if (owner.kind === 'local') {
      const distro = resolvedDistro || readAgyListState(owner, target)?.resolvedWslDistro
      clearWslAntigravityCache(target.runtime === 'wsl' ? distro : null)
    }
  }
}

async function assertChatSignInHost(owner: RuntimeClientTarget): Promise<void> {
  if (owner.kind === 'environment') {
    await assertRuntimeEnvironmentCapability(
      owner.environmentId,
      ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY,
      'This execution host does not support Antigravity chat sign-in yet. Update Orca on that host.'
    )
  }
}

export async function callAntigravityChatSignIn<TResult>(
  owner: RuntimeClientTarget,
  action: 'Start' | 'Cancel' | 'Complete',
  params?: { flowId: string; callbackUrl?: string } | { intent: AntigravityChatSignInIntent }
): Promise<RuntimeRpcSuccess<TResult>> {
  await assertChatSignInHost(owner)
  return callRuntimeRpcResponse<TResult>(owner, `accounts.antigravityChatSignIn${action}`, params, {
    // Adding an account first saves agy's current login, which may wait on a keychain dialog.
    timeoutMs: action === 'Start' ? ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS : 20_000,
    ...(action === 'Start'
      ? {
          paramsForStatus: (status) =>
            owner.kind === 'local' ||
            status?.capabilities?.includes(ANTIGRAVITY_CHAT_SIGN_IN_INTENT_RUNTIME_CAPABILITY)
              ? params
              : undefined
        }
      : {})
  })
}

/** The host's sign-in status: a snapshot, then one frame per newer revision. */
export async function subscribeAntigravityChatSignIn(
  owner: RuntimeClientTarget,
  handlers: RuntimeRpcSubscriptionHandlers
): Promise<{ unsubscribe: () => void }> {
  await assertChatSignInHost(owner)
  return subscribeRuntimeRpc(owner, 'accounts.antigravityChatSignInSubscribe', null, {
    ...handlers,
    onEvent: (result, runtimeId) => handlers.onEvent(Object.assign({}, result, { runtimeId }))
  })
}

/** The host's count of changes to agy's stored login, then each new count. An older host has no
 *  such stream: it answers once with a count that never moves, so its rows read once per open. */
export async function subscribeAntigravityLoginChanges(
  owner: RuntimeClientTarget,
  handlers: RuntimeRpcSubscriptionHandlers
): Promise<{ unsubscribe: () => void }> {
  if (
    owner.kind === 'environment' &&
    !(await runtimeEnvironmentSupportsCapability(
      owner.environmentId,
      ANTIGRAVITY_LOGIN_CHANGES_RUNTIME_CAPABILITY
    ))
  ) {
    handlers.onEvent({ loginRevision: 0 })
    return { unsubscribe: () => {} }
  }
  return subscribeRuntimeRpc(owner, 'accounts.antigravityLoginSubscribe', null, handlers)
}

export async function callAntigravityChatAuthConfig(
  owner: RuntimeClientTarget,
  config?: AntigravityChatAuthConfig
): Promise<AntigravityChatAuthConfig | null> {
  if (owner.kind === 'environment') {
    await assertRuntimeEnvironmentCapability(
      owner.environmentId,
      ANTIGRAVITY_CHAT_AUTH_CONFIG_RUNTIME_CAPABILITY,
      'Update Orca on this host to configure Gemini Enterprise for Antigravity chats.'
    )
  }
  return callRuntimeRpc<AntigravityChatAuthConfig | null>(
    owner,
    config ? 'accounts.antigravityChatAuthApply' : 'accounts.antigravityChatAuthGet',
    config,
    { timeoutMs: 20_000 }
  )
}

/** Reads, saves or clears the Gemini API key the host's Antigravity chat uses; never returns the key. */
export async function callAntigravityChatApiKey(
  owner: RuntimeClientTarget,
  action: { kind: 'status' } | { kind: 'save'; apiKey: string } | { kind: 'clear' }
): Promise<AntigravityChatApiKeyStatus> {
  if (owner.kind === 'environment') {
    await assertRuntimeEnvironmentCapability(
      owner.environmentId,
      ANTIGRAVITY_CHAT_KEY_AND_ADC_AUTH_RUNTIME_CAPABILITY,
      'Update Orca on this host to sign Antigravity chats in with a Gemini API key.'
    )
  }
  return action.kind === 'save'
    ? callRuntimeRpc<AntigravityChatApiKeyStatus>(
        owner,
        'accounts.antigravityChatApiKeySave',
        { apiKey: action.apiKey },
        {
          timeoutMs: 20_000
        }
      )
    : callRuntimeRpc<AntigravityChatApiKeyStatus>(
        owner,
        action.kind === 'clear'
          ? 'accounts.antigravityChatApiKeyClear'
          : 'accounts.antigravityChatApiKeyStatus',
        undefined,
        { timeoutMs: 20_000 }
      )
}

/** The credentials the host's chat could use; null from a host too old to say. */
export async function callAntigravityChatAuthDetect(
  owner: RuntimeClientTarget
): Promise<AntigravityChatAuthDetection | null> {
  if (
    owner.kind === 'environment' &&
    !(await runtimeEnvironmentSupportsCapability(
      owner.environmentId,
      ANTIGRAVITY_CHAT_AUTH_DETECT_RUNTIME_CAPABILITY
    ))
  ) {
    return null
  }
  return callRuntimeRpc<AntigravityChatAuthDetection | null>(
    owner,
    'accounts.antigravityChatAuthDetect',
    undefined,
    {
      timeoutMs: 10_000
    }
  )
}
