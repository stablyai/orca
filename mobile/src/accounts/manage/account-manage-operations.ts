import type { OrderedAccountProvider } from '../../../../src/shared/agent-accounts/provider-account-order'
import { MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH } from '../../../../src/shared/agent-accounts/managed-account-display-names'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

async function send(client: RpcClient, method: string, params: unknown): Promise<unknown> {
  const res = await client.sendRequest(method, params)
  if (!res.ok) {
    throw new Error(res.error.message)
  }
  return res.result
}

/** An empty name clears it, so the row shows the sign-in email again. */
export async function renameManagedAccount(
  client: RpcClient,
  provider: OrderedAccountProvider,
  accountId: string,
  name: string
): Promise<void> {
  const displayName = name.trim().slice(0, MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH) || null
  await send(client, provider === 'claude' ? 'accounts.renameClaude' : 'accounts.renameCodex', {
    accountId,
    displayName
  })
}

/** The host refuses when the row now holds a login other than the confirmed email and workspace.
 *  Resolves the host's warning when it dropped the row but sign-in files stayed on disk. */
export async function removeManagedAccount(
  client: RpcClient,
  provider: OrderedAccountProvider,
  account: { id: string; email: string; workspaceAccountId?: string | null }
): Promise<string | undefined> {
  const result = await send(
    client,
    provider === 'claude' ? 'accounts.removeClaude' : 'accounts.removeCodex',
    {
      accountId: account.id,
      expectedEmail: account.email,
      ...(provider === 'codex'
        ? { expectedWorkspaceAccountId: account.workspaceAccountId ?? null }
        : {})
    }
  )
  const warning =
    result && typeof result === 'object' && 'cleanupWarning' in result
      ? result.cleanupWarning
      : undefined
  return typeof warning === 'string' ? warning : undefined
}

/** `ids` is the provider's whole roster in its new order, as the desktop's drag saves it. */
export async function saveProviderAccountOrder(
  client: RpcClient,
  provider: OrderedAccountProvider,
  ids: readonly string[]
): Promise<void> {
  await send(client, 'settings.update', { providerAccountOrder: { [provider]: [...ids] } })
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
