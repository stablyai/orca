import type {
  AntigravityAccountRenameResult,
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { ANTIGRAVITY_ACCOUNT_ORDER_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { renameUnsupportedOnOldHost } from '../observations/runtime-provider-accounts-client'
import {
  clearWslAntigravityCache,
  updateWslAntigravityAccountDisplayName
} from '../observations/wsl-antigravity-owner-usage-store'

export async function renameAntigravityAccount(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  accountId: string,
  displayName: string | null,
  hostLabel: string | null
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
        target.wslDistro?.trim() || result.resolvedWslDistro || null,
        result.accountId,
        result.displayName
      )
    }
    return result
  } catch (error) {
    throw owner.kind === 'environment' ? renameUnsupportedOnOldHost(error, hostLabel) : error
  }
}

export async function reorderAntigravityAccounts(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  accountIds: readonly string[]
): Promise<AntigravityAccountState> {
  const result = await callRuntimeRpc<AntigravityAccountState>(
    owner,
    'accounts.antigravityReorder',
    undefined,
    {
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
    }
  )
  if (owner.kind === 'local' && target.runtime === 'wsl') {
    clearWslAntigravityCache(target.wslDistro?.trim() || result.resolvedWslDistro?.trim() || null)
  }
  return result
}
