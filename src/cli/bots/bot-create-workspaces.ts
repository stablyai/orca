// The workspaces `orca bot create --offer --worktree` hands to the proposed bot, here or on a paired server.
import type { HandedWorkspace } from '../../shared/bots/workspaces/bot-made-for-workspaces'
import type {
  RuntimeWorktreePsResult,
  RuntimeWorktreePsSummary,
  RuntimeWorktreeRecord
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeClient } from '../runtime/client'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import {
  formatOmittedHosts,
  resolveOmittedHostScopeSelectors,
  type OmittedHostScopeSelector
} from '../hosts/omitted-host-scope-selectors'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  readPairedRowsUntilFound,
  serverRows,
  type NamedPairedRows
} from '../workspaces/worktree-ps-fleet'
import { WORKTREE_PS_SINCE_READ_LIMIT } from '../workspaces/worktree-ps-recent'

/** Forms only `worktree.show` resolves, on the host asked, even if a workspace is named like one. */
const SHOW_ONLY_SELECTOR = /^(path|branch|issue|identity):/

function selectorValue(selector: string): string {
  return selector.replace(/^(id|name):/, '')
}

function rowsNamed(
  rows: readonly RuntimeWorktreePsSummary[],
  selector: string
): RuntimeWorktreePsSummary[] {
  if (SHOW_ONLY_SELECTOR.test(selector)) {
    return []
  }
  const value = selectorValue(selector)
  return rows.filter((row) =>
    selector.startsWith('id:')
      ? row.worktreeId === value
      : selector.startsWith('name:')
        ? row.displayName === value
        : row.worktreeId === value || row.displayName === value
  )
}

/** An id, bare or `id:`, names one workspace; a name could also be on a server not read yet. */
function matchedById(rows: readonly RuntimeWorktreePsSummary[], selector: string): boolean {
  return (
    !selector.startsWith('name:') && rows.some((row) => row.worktreeId === selectorValue(selector))
  )
}

type PairedLookup = NamedPairedRows & { servers: readonly OmittedHostScopeSelector[] }

/** Paired servers' rows, read only for selectors nothing on this host answers. */
async function pairedRowsFor(
  local: RuntimeWorktreePsResult,
  params: { limit: number },
  selectors: readonly string[],
  readRows: typeof serverRows
): Promise<PairedLookup> {
  const elsewhere = selectors.filter(
    (selector) =>
      !SHOW_ONLY_SELECTOR.test(selector) && rowsNamed(local.worktrees, selector).length === 0
  )
  const omitted = local.hostScope?.omittedHostIds ?? []
  // Only a saved server can be asked; an SSH or unknown host left out is not a failed read.
  const servers =
    elsewhere.length === 0
      ? []
      : (await resolveOmittedHostScopeSelectors(omitted)).filter((server) => server.selector)
  if (servers.length === 0) {
    return { rows: [], unreadHostIds: [], servers }
  }
  const read = await readPairedRowsUntilFound(
    servers.map((server) => server.hostId),
    params,
    (rows) => {
      if (elsewhere.some((selector) => rowsNamed(rows, selector).length === 0)) {
        return 'none'
      }
      return elsewhere.every((selector) => matchedById(rows, selector)) ? 'all' : 'maybe-ambiguous'
    },
    readRows
  )
  return { ...read, servers }
}

/** Refuses a name that several paired servers have, or that one we could not read may have too. */
function refuseUnsettledName(selector: string, paired: PairedLookup): void {
  const matches = rowsNamed(paired.rows, selector)
  const ids = [...new Set(matches.map((row) => row.worktreeId))]
  if (
    ids.length === 0 ||
    matchedById(matches, selector) ||
    (ids.length === 1 && paired.unreadHostIds.length === 0)
  ) {
    return
  }
  const name = JSON.stringify(selectorValue(selector))
  const foundHostIds = [...new Set(matches.flatMap((row) => row.hostId ?? []))]
  const found = formatOmittedHosts(foundHostIds, paired.servers)
  const unread = formatOmittedHosts(paired.unreadHostIds, paired.servers)
  const exact = ids.map((id) => `--worktree ${quoteCliCommandArgument(`id:${id}`)}`)
  throw new RuntimeClientError(
    'selector_ambiguous',
    ids.length > 1
      ? `More than one workspace is named ${name}, on ${found}. No bot was proposed.`
      : `A workspace named ${name} is on ${found}, but ${unread} could not be fully read and may have one too. No bot was proposed.`,
    {
      validSelectorForms: ids.map((id) => `id:${id}`),
      nextSteps: [
        ids.length > 1
          ? `Pass the id of the workspace you mean: ${exact.join(' or ')}.`
          : `If that is the workspace you mean, pass its id: ${exact[0]}. If not, retry once the other server can be read.`
      ]
    }
  )
}

export async function handedWorkspacesOf(
  client: RuntimeClient,
  selectors: string[],
  readRows: typeof serverRows = serverRows
): Promise<HandedWorkspace[]> {
  if (selectors.length === 0) {
    return []
  }
  const params = { limit: WORKTREE_PS_SINCE_READ_LIMIT }
  const local = (await client.call<RuntimeWorktreePsResult>('worktree.ps', params)).result
  const paired = await pairedRowsFor(local, params, selectors, readRows)
  const found: HandedWorkspace[] = []
  for (const selector of selectors) {
    const here = rowsNamed(local.worktrees, selector)
    if (here.length === 0) {
      refuseUnsettledName(selector, paired)
    }
    const matches = here.length > 0 ? here : rowsNamed(paired.rows, selector)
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
