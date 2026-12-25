// The workspaces `orca bot create --offer --worktree` hands to the proposed bot, here or on a paired server.
import type { HandedWorkspace } from '../../shared/bots/bot-made-for-workspaces'
import type {
  RuntimeWorktreePsResult,
  RuntimeWorktreePsSummary,
  RuntimeWorktreeRecord
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeClient } from '../runtime/client'
import { readPairedRowsUntilFound } from '../workspaces/worktree-ps-fleet'
import { WORKTREE_PS_SINCE_READ_LIMIT } from '../workspaces/worktree-ps-recent'

/** Forms only `worktree.show` resolves, on the host asked; a listed row's id or name never has one. */
const SHOW_ONLY_SELECTOR = /^(path|branch|issue|identity):/

function rowsNamed(
  rows: readonly RuntimeWorktreePsSummary[],
  selector: string
): RuntimeWorktreePsSummary[] {
  const value = selector.replace(/^(id|name):/, '')
  return rows.filter((row) =>
    selector.startsWith('id:')
      ? row.worktreeId === value
      : selector.startsWith('name:')
        ? row.displayName === value
        : row.worktreeId === value || row.displayName === value
  )
}

/** Paired servers' rows, read only for selectors nothing on this host answers. */
async function pairedRowsFor(
  local: RuntimeWorktreePsResult,
  params: { limit: number },
  selectors: readonly string[]
): Promise<RuntimeWorktreePsSummary[]> {
  const elsewhere = selectors.filter(
    (selector) =>
      !SHOW_ONLY_SELECTOR.test(selector) && rowsNamed(local.worktrees, selector).length === 0
  )
  const servers = local.hostScope?.omittedHostIds ?? []
  if (elsewhere.length === 0 || servers.length === 0) {
    return []
  }
  return await readPairedRowsUntilFound(servers, params, (rows) => {
    if (elsewhere.some((selector) => rowsNamed(rows, selector).length === 0)) {
      return 'none'
    }
    // An id names one workspace; a name could also be on a server still answering.
    return elsewhere.every((selector) => selector.startsWith('id:')) ? 'all' : 'maybe-ambiguous'
  })
}

export async function handedWorkspacesOf(
  client: RuntimeClient,
  selectors: string[]
): Promise<HandedWorkspace[]> {
  if (selectors.length === 0) {
    return []
  }
  const params = { limit: WORKTREE_PS_SINCE_READ_LIMIT }
  const local = (await client.call<RuntimeWorktreePsResult>('worktree.ps', params)).result
  const pairedRows = await pairedRowsFor(local, params, selectors)
  const found: HandedWorkspace[] = []
  for (const selector of selectors) {
    const here = rowsNamed(local.worktrees, selector)
    const matches = here.length > 0 ? here : rowsNamed(pairedRows, selector)
    const record =
      matches.length === 1
        ? { id: matches[0]!.worktreeId, displayName: matches[0]!.displayName }
        : (
            await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
              worktree: selector
            })
          ).result.worktree
    if (!found.some((entry) => entry.id === String(record.id))) {
      found.push({ id: String(record.id), name: String(record.displayName || selector) })
    }
  }
  return found
}
