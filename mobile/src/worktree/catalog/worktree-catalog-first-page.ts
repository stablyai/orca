import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { SendRequestOptions } from '../../transport/rpc/unvalidated-rpc-request-port'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { Worktree } from '../workspace-list/workspace-list-types'
import { worktreeCatalogRead } from './worktree-catalog-operations'
import { admitWorktreeCatalogResponse } from './worktree-catalog-snapshot-client'

// About two screens of rows: small enough to arrive well ahead of a large catalog on a slow link.
export const WORKTREE_FIRST_PAGE_LIMIT = 60

/**
 * The host's first rows by its own ranking (pinned, unread, active, then most recent output), to
 * draw while the full catalog is still arriving. Null when the host refuses or answers otherwise.
 */
export async function readWorktreeFirstPage(
  client: RpcClient,
  options: SendRequestOptions,
  onReply?: (reply: RpcResponse) => void
): Promise<Worktree[] | null> {
  const reply = await worktreeCatalogRead.request(
    client,
    { limit: WORKTREE_FIRST_PAGE_LIMIT },
    options
  )
  onReply?.(reply)
  const catalog = worktreeCatalogRead.interpret(reply)
  if (!catalog.accepted) {
    return null
  }
  const admission = admitWorktreeCatalogResponse(catalog.value, null)
  return admission.kind === 'full' ? admission.worktrees : null
}
