import { AccountsSnapshotSchema, type AccountsSnapshot } from '../../accounts/accounts-snapshot'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

const accountsList = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'accounts.list',
    method: 'accounts.list',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('accounts-snapshot', AccountsSnapshotSchema)
  })
)

export type AccountsReadOutcome =
  | { kind: 'snapshot'; snapshot: AccountsSnapshot; sentAt: number }
  | { kind: 'failed'; sentAt: number }
  /** Settled after a reconnect: it speaks for the old connection, so it is dropped. */
  | { kind: 'superseded' }

/** One accounts.list read (no usage refresh), dated by when it was sent rather than when it settled. */
export async function readAccountsOnce(
  client: Pick<RpcClient, 'sendRequest' | 'getLastConnectedAt'>,
  now: () => number = Date.now
): Promise<AccountsReadOutcome> {
  const sentAt = now()
  const reconnectedSince = () => (client.getLastConnectedAt() ?? 0) > sentAt
  try {
    const snapshot = accountsList.interpret(
      await accountsList.request(client, { refreshUsage: false })
    )
    return reconnectedSince() ? { kind: 'superseded' } : { kind: 'snapshot', snapshot, sentAt }
  } catch {
    return reconnectedSince() ? { kind: 'superseded' } : { kind: 'failed', sentAt }
  }
}

/** A read only lands if nothing newer (a streamed snapshot) arrived while it was out. */
export function readIsNewest(sentAt: number, cachedUpdatedAt: number): boolean {
  return cachedUpdatedAt <= sentAt
}
