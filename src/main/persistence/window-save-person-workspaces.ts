// A window only ever shows a teammate's workspace; it never saves one as its own. The renderer
// filters its snapshot first; this is the boundary that holds if it ever misses a field.
import { isPersonWorkspaceKey } from '../../shared/workspace/identity/person-workspace-key'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** The save with every record entry keyed by a person's workspace dropped; the same object when none is. */
export function windowSaveWithoutPersonWorkspaces<T extends object>(save: T): T {
  const dropped: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(save)) {
    if (isPlainRecord(value) && Object.keys(value).some(isPersonWorkspaceKey)) {
      dropped[field] = Object.fromEntries(
        Object.entries(value).filter(([key]) => !isPersonWorkspaceKey(key))
      )
    }
  }
  const next = Object.keys(dropped).length > 0 ? { ...save, ...dropped } : null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `next` is `save` with some records narrowed to subsets of themselves.
  return (next ?? save) as T
}
