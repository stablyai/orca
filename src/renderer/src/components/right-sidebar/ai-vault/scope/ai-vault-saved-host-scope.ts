import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '../../../../../../shared/execution-host/execution-host'
import { getRendererStorage } from './ai-vault-view-options-persistence'

export const AI_VAULT_HOST_SCOPE_STORAGE_KEY = 'orca.aiVault.hostScope.v1'

type HostScopeStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** The host the person last picked in Session History; null means follow the workspace's host. */
export function readAiVaultSavedHostScope(
  storage: HostScopeStorage | null = getRendererStorage()
): ExecutionHostScope | null {
  try {
    const raw = storage?.getItem(AI_VAULT_HOST_SCOPE_STORAGE_KEY)
    return raw === ALL_EXECUTION_HOSTS_SCOPE ? raw : (parseExecutionHostId(raw)?.id ?? null)
  } catch {
    return null
  }
}

export function writeAiVaultSavedHostScope(
  scope: ExecutionHostScope | null,
  storage: HostScopeStorage | null = getRendererStorage()
): void {
  try {
    // Per client, like the view options, so desktop and a paired phone keep their own pick.
    if (scope) {
      storage?.setItem(AI_VAULT_HOST_SCOPE_STORAGE_KEY, scope)
    } else {
      storage?.removeItem(AI_VAULT_HOST_SCOPE_STORAGE_KEY)
    }
  } catch {
    // Storage can be full or blocked; the pick still applies until the panel unmounts.
  }
}

/** The saved pick while its host is still in the menu, otherwise the workspace's default. */
export function resolveAiVaultHostScope(args: {
  savedScope: ExecutionHostScope | null
  activeExecutionHostScope: ExecutionHostId | null
  defaultExecutionHostScope: ExecutionHostScope
  availableExecutionHostScopes?: readonly ExecutionHostScope[]
}): ExecutionHostScope {
  const { savedScope } = args
  if (!savedScope) {
    return args.defaultExecutionHostScope
  }
  const available =
    savedScope === LOCAL_EXECUTION_HOST_ID ||
    savedScope === ALL_EXECUTION_HOSTS_SCOPE ||
    savedScope === args.activeExecutionHostScope ||
    (args.availableExecutionHostScopes ?? []).includes(savedScope)
  return available ? savedScope : args.defaultExecutionHostScope
}
