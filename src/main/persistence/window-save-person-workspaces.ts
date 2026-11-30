// A window only ever shows a teammate's workspace; it never saves one as its own. The renderer
// filters its snapshot first; this is the boundary that holds if it ever misses a field.
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey
} from '../../shared/workspace/identity/person-workspace-key'

const SCALAR_WORKSPACE_FIELDS: ReadonlySet<string> = new Set([
  'activeWorktreeId',
  'activeWorkspaceKey'
])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** The save with every record entry keyed by a person's workspace dropped and any scalar active
 *  person workspace normalized to its Home; returns the same object when none is present. */
export function windowSaveWithoutPersonWorkspaces<T extends object>(save: T): T {
  const dropped: Record<string, unknown> = {}
  const entries = Object.entries(save)
  const activeWorktreeRaw = 'activeWorktreeId' in save ? save.activeWorktreeId : undefined
  const rewrittenActiveHome =
    typeof activeWorktreeRaw === 'string' && isPersonWorkspaceKey(activeWorktreeRaw)
      ? homeOfPersonWorkspace(activeWorktreeRaw)
      : undefined
  const byWorktreeRaw = 'activeTabIdByWorktree' in save ? save.activeTabIdByWorktree : undefined
  const byWorktree = isPlainRecord(byWorktreeRaw) ? byWorktreeRaw : null

  for (const [field, value] of entries) {
    if (isPlainRecord(value) && Object.keys(value).some(isPersonWorkspaceKey)) {
      dropped[field] = Object.fromEntries(
        Object.entries(value).filter(([key]) => !isPersonWorkspaceKey(key))
      )
    } else if (
      SCALAR_WORKSPACE_FIELDS.has(field) &&
      typeof value === 'string' &&
      isPersonWorkspaceKey(value)
    ) {
      dropped[field] = homeOfPersonWorkspace(value)
    } else if (field === 'activeTabId' && rewrittenActiveHome !== undefined) {
      dropped[field] =
        rewrittenActiveHome && byWorktree && typeof byWorktree[rewrittenActiveHome] === 'string'
          ? byWorktree[rewrittenActiveHome]
          : null
    }
  }
  const next = Object.keys(dropped).length > 0 ? { ...save, ...dropped } : null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `next` is `save` with some records narrowed to subsets of themselves.
  return (next ?? save) as T
}
