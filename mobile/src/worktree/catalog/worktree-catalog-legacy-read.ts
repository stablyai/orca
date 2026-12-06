import { waitForPromiseWithSignal } from '../../../../src/shared/concurrency/abort-signal-reason'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { Worktree } from '../workspace-list/workspace-list-types'
import { readWorktreeFirstPage, WORKTREE_FIRST_PAGE_LIMIT } from './worktree-catalog-first-page'
import {
  type WorktreeCatalogPageBudget,
  WorktreePageConnectionChanged
} from './worktree-catalog-page-budget'
import { isLegacyOversize, isPageBridgeRefusal } from './worktree-catalog-page-reply'
import {
  readWorktreeCatalogSnapshot,
  WORKTREE_PS_FULL_LIMIT,
  WorktreeCatalogReadError,
  type WorktreeCatalogSnapshot
} from './worktree-catalog-snapshot-client'
import { pageConnectionStamp } from './worktree-page-capability'

export async function readHostedLegacyWorktreeCatalog(args: {
  client: RpcClient
  connection: string
  held: WorktreeCatalogSnapshot | undefined
  budget: WorktreeCatalogPageBudget
  signal: AbortSignal
  uncertain: boolean
  scope: string
  onFirstPage?: (rows: Worktree[]) => void
}): Promise<WorktreeCatalogSnapshot> {
  const { client, connection, held, budget, signal, uncertain, scope, onFirstPage } = args
  const params = { limit: WORKTREE_PS_FULL_LIMIT, acceptRowDelta: true, afterSnapshotId: null }
  const authority = pageConnectionStamp(client, params)
  const base =
    held?.legacy?.connection === connection &&
    held.legacy.authority === authority &&
    held.legacy.scope === scope
      ? held
      : undefined
  const assertLegacy = (sent: unknown) => {
    budget.assertCurrent(connection)
    if (pageConnectionStamp(client, sent) !== authority) {
      throw new WorktreePageConnectionChanged()
    }
  }
  const onReply = (reply: RpcResponse, sent: unknown) => {
    budget.hop()
    budget.charge(reply)
    assertLegacy(sent)
  }
  const firstParams = { limit: WORKTREE_FIRST_PAGE_LIMIT }
  if (!held && onFirstPage && pageConnectionStamp(client, firstParams) === authority) {
    void readWorktreeFirstPage(
      client,
      {
        ...budget.options(connection, 15_000),
        beforeSend: () => assertLegacy(firstParams)
      },
      (reply) => onReply(reply, firstParams)
    )
      .then((rows) => {
        if (rows) {
          onFirstPage(rows)
        }
      })
      .catch(() => {})
  }
  try {
    const result = await waitForPromiseWithSignal(
      readWorktreeCatalogSnapshot(client, base, budget.options(connection), {
        onReply,
        beforeSend: assertLegacy
      }),
      signal
    )
    assertLegacy(params)
    return result === base ? result : { ...result, legacy: { connection, authority, scope } }
  } catch (error) {
    if (isLegacyOversize(error)) {
      throw new WorktreeCatalogReadError('legacy_reply_too_large', uncertain)
    }
    if (isPageBridgeRefusal(error)) {
      throw new WorktreeCatalogReadError(
        error.code === 'too-many-pending' ? 'page_busy' : 'page_undeliverable'
      )
    }
    throw error
  }
}
