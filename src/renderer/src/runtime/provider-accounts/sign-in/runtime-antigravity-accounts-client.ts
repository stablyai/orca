import type { AntigravityChatAuthConfig } from '../../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import {
  ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS,
  type AntigravityAccountRenameResult,
  type AntigravityAccountSelectResult,
  type AntigravityAccountState,
  type AntigravityChatSignInIntent,
  type AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { presentManualAccountSwitch } from '@/lib/provider-accounts/manual-account-switch-prompt'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
  ANTIGRAVITY_ACCOUNT_ORDER_RUNTIME_CAPABILITY,
  MANUAL_ACCOUNT_SWITCH_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_SIGN_IN_INTENT_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_AUTH_CONFIG_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_AUTH_DETECT_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_KEY_AND_ADC_AUTH_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY,
  ANTIGRAVITY_LOGIN_CHANGES_RUNTIME_CAPABILITY
} from '../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { RuntimeRpcSuccess } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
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
import { renameUnsupportedOnOldHost } from '../observations/runtime-provider-accounts-client'
import {
  invalidateWslAntigravityOwnerUsage,
  updateWslAntigravityAccountDisplayName
} from '../observations/wsl-antigravity-owner-usage-store'
import {
  subscribeRuntimeRpc,
  type RuntimeRpcSubscriptionHandlers
} from '../../rpc/subscriptions/runtime-rpc-subscribe'

export async function callAntigravityAccounts(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  /** `ReadCurrent` only where a List answered `currentAccount.unread`, so the host has it. */
  action: 'List' | 'ReadCurrent' | 'AddCurrent' | 'Select' | 'Remove',
  accountId?: string
): Promise<AntigravityAccountState> {
  if (owner.kind === 'environment') {
    await assertRuntimeEnvironmentCapability(
      owner.environmentId,
      ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
      'This execution host does not support native Antigravity Accounts yet. Update Orca on that host.'
    )
  }
  const result = await callRuntimeRpc<AntigravityAccountState>(
    owner,
    `accounts.antigravity${action}`,
    action === 'Select' || action === 'Remove' ? { target, accountId } : target,
    // Every action but List may wait on the keychain dialog that reading agy's login can raise.
    { timeoutMs: action === 'List' ? 20_000 : ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS }
  )
  if (
    owner.kind === 'local' &&
    target.runtime === 'wsl' &&
    (action === 'Select' || action === 'AddCurrent' || action === 'Remove')
  ) {
    invalidateWslAntigravityOwnerUsage(target.wslDistro ?? result.resolvedWslDistro ?? null)
  }
  return result
}

export async function renameAntigravityAccount(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  accountId: string,
  displayName: string | null,
  hostLabel: string
): Promise<AntigravityAccountRenameResult> {
  try {
    const result = await callRuntimeRpc<AntigravityAccountRenameResult>(
      owner,
      'accounts.antigravityRename',
      { target, accountId, displayName },
      { timeoutMs: 20_000 }
    )
    if (owner.kind === 'local' && target.runtime === 'wsl') {
      updateWslAntigravityAccountDisplayName(
        target.wslDistro ?? result.resolvedWslDistro ?? null,
        result.accountId,
        result.displayName
      )
    }
    return result
  } catch (error) {
    throw owner.kind === 'environment' ? renameUnsupportedOnOldHost(error, hostLabel) : error
  }
}

export function reorderAntigravityAccounts(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  accountIds: readonly string[]
): Promise<AntigravityAccountState> {
  return callRuntimeRpc(owner, 'accounts.antigravityReorder', undefined, {
    timeoutMs: 20_000,
    paramsForStatus: (status) => {
      if (
        owner.kind === 'environment' &&
        !status?.capabilities?.includes(ANTIGRAVITY_ACCOUNT_ORDER_RUNTIME_CAPABILITY)
      ) {
        throw new Error('Update Orca on this host to reorder its saved Antigravity accounts.')
      }
      return { target, accountIds }
    }
  })
}

/** Selects a saved account; the host decides what happens to agy already running on its lane. */
export async function selectAntigravityAccount(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  accountId: string
): Promise<AntigravityAccountSelectResult> {
  if (owner.kind === 'environment') {
    await assertRuntimeEnvironmentCapability(
      owner.environmentId,
      ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
      'This execution host does not support native Antigravity Accounts yet. Update Orca on that host.'
    )
  }
  // WSL lanes keep their running agy; this window's own still say so to the host.
  const terminals =
    target.runtime === 'host'
      ? { manualSwitchMode: 'interactive' as const }
      : owner.kind === 'local' && !isWebClientLocation()
        ? { movesRunningSessions: true as const }
        : {}
  let resolvedDistro: string | null = target.wslDistro ?? null
  try {
    const result = await callRuntimeRpc<AntigravityAccountSelectResult>(
      owner,
      'accounts.antigravitySelect',
      { target, accountId, ...terminals },
      {
        timeoutMs: ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS,
        // Older hosts reject a switch that carries the manual-switch mode.
        paramsForStatus: (status) =>
          owner.kind === 'local' ||
          !('manualSwitchMode' in terminals) ||
          status?.capabilities?.includes(MANUAL_ACCOUNT_SWITCH_RUNTIME_CAPABILITY)
            ? { target, accountId, ...terminals }
            : { target, accountId }
      }
    )
    resolvedDistro = target.wslDistro ?? result.resolvedWslDistro ?? null
    presentManualAccountSwitch(owner, result.manualSwitch)
    return result
  } finally {
    // Invalidate even if a post-write check failed so stale account A quota never stays pinned.
    if (owner.kind === 'local' && target.runtime === 'wsl') {
      invalidateWslAntigravityOwnerUsage(resolvedDistro)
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
  return callRuntimeRpcResponse(owner, `accounts.antigravityChatSignIn${action}`, params, {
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
  return callRuntimeRpc(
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
    ? callRuntimeRpc(
        owner,
        'accounts.antigravityChatApiKeySave',
        { apiKey: action.apiKey },
        {
          timeoutMs: 20_000
        }
      )
    : callRuntimeRpc(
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
  return callRuntimeRpc(owner, 'accounts.antigravityChatAuthDetect', undefined, {
    timeoutMs: 10_000
  })
}
