// The one outbound boundary of a teammate's calls: their own workspace (a person key) goes out as
// the Home it is in (`toWireWorkspaceId`), wherever an answer names it, so no handler maps its own.
// A terminal's id keeps the key it was minted with: it is an id, not a workspace.
// Pure: plugin hooks (in the CLI's program too) import it without the RPC core.
import {
  isPersonWorkspaceKey,
  physicalWorkspaceOf
} from '../../../shared/workspace/identity/person-workspace-key'

// `toWireWorkspaceId`'s mapping (person-workspace-target.ts), kept free of the runtime's imports.
const toWireWorkspaceId = physicalWorkspaceOf

/** `value` with every person key it holds as its Home; unchanged parts are kept, not copied. */
export function toWireWorkspaces(value: unknown): unknown {
  if (typeof value === 'string') {
    return isPersonWorkspaceKey(value) ? toWireWorkspaceId(value) : value
  }
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const wired = toWireWorkspaces(item)
      changed ||= wired !== item
      return wired
    })
    return changed ? next : value
  }
  if (
    typeof value !== 'object' ||
    value === null ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return value
  }
  let changed = false
  const next: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    const wiredKey = isPersonWorkspaceKey(key) ? toWireWorkspaceId(key) : key
    const wired = toWireWorkspaces(item)
    changed ||= wired !== item || wiredKey !== key
    next[wiredKey] = wired
  }
  return changed ? next : value
}
