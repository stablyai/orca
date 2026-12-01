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
  /** The connection changed while it was out: it speaks for the old one, so it is dropped. */
  | { kind: 'superseded' }

/** One accounts.list read (no usage refresh), dated by when it was sent rather than when it settled. */
export async function readAccountsOnce(
  client: Pick<RpcClient, 'sendRequest' | 'getLastConnectedAt' | 'getGeneration'>
): Promise<AccountsReadOutcome> {
  // A relay cutover can move the connection mid-read; compare the connection itself, not the clock.
  const connectedAt = client.getLastConnectedAt()
  // Never dated before the connection it was sent on, even with the device clock stepped back, so whatever it
  // writes counts as this connection's and it replaces anything from an earlier one.
  const sentAt = Math.max(Date.now(), connectedAt ?? 0)
  const generation = client.getGeneration?.()
  const superseded = () =>
    client.getLastConnectedAt() !== connectedAt || client.getGeneration?.() !== generation
  try {
    const snapshot = accountsList.interpret(
      await accountsList.request(client, { refreshUsage: false })
    )
    return superseded() ? { kind: 'superseded' } : { kind: 'snapshot', snapshot, sentAt }
  } catch {
    return superseded() ? { kind: 'superseded' } : { kind: 'failed', sentAt }
  }
}

/**
 * Whether a read replaces what the cache holds: always over nothing, an unreadable (null) snapshot or one
 * restored from storage (whose date may be ahead of a clock set back), else only over data no newer than its send.
 */
export function readShouldLand(
  sentAt: number,
  cached: { data: unknown; dataUpdatedAt: number; restored: boolean }
): boolean {
  return cached.data == null || cached.restored || cached.dataUpdatedAt <= sentAt
}
