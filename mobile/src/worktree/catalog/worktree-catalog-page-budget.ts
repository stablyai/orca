import { throwIfSignalAborted } from '../../../../src/shared/concurrency/abort-signal-reason'
import { WORKTREE_PS_PAGED_LIMIT } from '../../../../src/shared/worktree/catalog/worktree-catalog-pages'
import { utf8ByteLength } from '../../mobile-web-shell/bridge/protocol/bridge-caps'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { receivedWorktreePageRows } from './worktree-catalog-page-reply'
import { WorktreeCatalogReadError } from './worktree-catalog-read-error'
import { pageConnectionStamp } from './worktree-page-capability'

export const DEADLINE_MS = 90_000
const MAX_ATTEMPT_BYTES = 64 * 1024 * 1024
const MAX_REPLIES = 1024
const MAX_RECEIVED_ROWS = WORKTREE_PS_PAGED_LIMIT * 2

export class WorktreePageConnectionChanged extends Error {}

export class WorktreeCatalogPageBudget {
  private readonly deadline = Date.now() + DEADLINE_MS
  private receivedBytes = 0
  private receivedRows = 0
  private replies = 0

  constructor(
    private readonly client: RpcClient,
    private readonly signal: AbortSignal
  ) {}

  hop(): void {
    if (++this.replies > MAX_REPLIES) {
      throw new WorktreeCatalogReadError('page_limit_capacity')
    }
  }

  charge(raw: RpcResponse, countRows = true): number {
    const bytes = utf8ByteLength(JSON.stringify(raw))
    this.receivedBytes += bytes
    if (this.receivedBytes > MAX_ATTEMPT_BYTES) {
      throw new WorktreeCatalogReadError('page_limit_capacity')
    }
    if (countRows) {
      this.chargeRows(raw)
    }
    return bytes
  }

  chargeRows(raw: RpcResponse): void {
    this.receivedRows += receivedWorktreePageRows(raw)
    if (this.receivedRows > MAX_RECEIVED_ROWS) {
      throw new WorktreeCatalogReadError('page_limit_capacity')
    }
  }

  options(connection: string, maxMs = DEADLINE_MS): SendRequestOptions {
    this.assertCurrent(connection)
    return {
      signal: this.signal,
      beforeSend: () => this.assertCurrent(connection),
      timeoutMs: Math.min(maxMs, this.deadline - Date.now()),
      budgetSpansConnect: true,
      failWhenDisconnected: true
    }
  }

  assertCurrent(connection: string, params?: unknown): void {
    throwIfSignalAborted(this.signal)
    if (
      this.receivedBytes > MAX_ATTEMPT_BYTES ||
      this.receivedRows > MAX_RECEIVED_ROWS ||
      this.replies > MAX_REPLIES
    ) {
      throw new WorktreeCatalogReadError('page_limit_capacity')
    }
    if (Date.now() >= this.deadline) {
      throw new WorktreeCatalogReadError('page_limit_time')
    }
    if (pageConnectionStamp(this.client, params) !== connection) {
      throw new WorktreePageConnectionChanged()
    }
    if (this.client.getState() !== 'connected') {
      throw new WorktreeCatalogReadError('not_connected')
    }
  }
}
