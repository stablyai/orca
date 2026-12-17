import type { OrderedAccountProvider } from '../../../../src/shared/agent-accounts/provider-account-order'
import { MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH } from '../../../../src/shared/agent-accounts/managed-account-display-names'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

async function send(client: RpcClient, method: string, params: unknown): Promise<void> {
  const res = await client.sendRequest(method, params)
  if (!res.ok) {
    throw new Error(res.error.message)
  }
}

/** An empty name clears it, so the row shows the sign-in email again. */
export function renameManagedAccount(
  client: RpcClient,
  provider: OrderedAccountProvider,
  accountId: string,
  name: string
): Promise<void> {
  const displayName = name.trim().slice(0, MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH) || null
  return send(client, provider === 'claude' ? 'accounts.renameClaude' : 'accounts.renameCodex', {
    accountId,
    displayName
  })
}

/** The host refuses when the row now holds a login other than `expectedEmail`, the one confirmed. */
export function removeManagedAccount(
  client: RpcClient,
  provider: OrderedAccountProvider,
  account: { id: string; email: string }
): Promise<void> {
  return send(client, provider === 'claude' ? 'accounts.removeClaude' : 'accounts.removeCodex', {
    accountId: account.id,
    expectedEmail: account.email
  })
}

/** `ids` is the provider's whole roster in its new order, as the desktop's drag saves it. */
export function saveProviderAccountOrder(
  client: RpcClient,
  provider: OrderedAccountProvider,
  ids: readonly string[]
): Promise<void> {
  return send(client, 'settings.update', { providerAccountOrder: { [provider]: [...ids] } })
}

/** The roster with `index` moved one place up or down; null at either end. */
export function movedAccountIds(
  ids: readonly string[],
  index: number,
  step: -1 | 1
): string[] | null {
  const to = index + step
  if (index < 0 || index >= ids.length || to < 0 || to >= ids.length) {
    return null
  }
  const next = [...ids]
  ;[next[index], next[to]] = [next[to]!, next[index]!]
  return next
}
