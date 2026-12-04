// The one outbound boundary of a teammate's calls: their own workspace (a person key) goes out as
// the Home it is in (`toWireWorkspaceId`) in every field and map an answer names a workspace by, so
// no handler maps its own. A terminal's id keeps the key it was minted with: it is an id, not a
// workspace.
// Pure: plugin hooks (in the CLI's program too) import it without the RPC core.
import {
  isPersonWorkspaceKey,
  physicalWorkspaceOf
} from '../../../shared/workspace/identity/person-workspace-key'

// `toWireWorkspaceId`'s mapping (person-workspace-target.ts), kept free of the runtime's imports.
const toWireWorkspaceId = physicalWorkspaceOf

/** A field defined to hold a workspace id, or ids: `worktreeId`, `workspaceId`, a frame's
 *  `worktree`, `homeWorkspaceId`, `worktreeIds`. */
const WORKSPACE_ID_FIELD = /(?:^|[a-z])[Ww]ork(?:tree|space)(?:Ids?)?$/
/** A map keyed by workspace id: `tabsByWorktree`, `pagesByWorktreeId`, `unifiedTabs`. */
const WORKSPACE_KEYED_MAP = /By(?:Worktree|Workspace)(?:Ids?)?$|^unifiedTabs$/

/** `value` with every person key in a workspace-id field, or keying a workspace map, as its Home.
 *  Free text (a file's content, a name, terminal output) goes as it is, whatever it spells. Unchanged
 *  parts are kept, not copied. */
export function toWireWorkspaces(value: unknown): unknown {
  return withWorkspaceIds(value, (id) => (isPersonWorkspaceKey(id) ? toWireWorkspaceId(id) : id))
}

/** `value` with `rename` applied to each workspace id it names: the strings of a workspace-id field
 *  and the keys of a workspace-keyed map, and nothing else. Unchanged parts are kept, not copied. */
export function withWorkspaceIds(value: unknown, rename: (id: string) => string): unknown {
  return renamed(value, rename, false, false)
}

/** `idField`: `value` is a workspace-id field's (an id, or a list of them); `keyedMap`: its keys are
 *  workspace ids. */
function renamed(
  value: unknown,
  rename: (id: string) => string,
  idField: boolean,
  keyedMap: boolean
): unknown {
  if (typeof value === 'string') {
    return idField ? rename(value) : value
  }
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const wire = renamed(item, rename, idField, false)
      changed ||= wire !== item
      return wire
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
    const wiredKey = keyedMap ? rename(key) : key
    const wire = renamed(item, rename, WORKSPACE_ID_FIELD.test(key), WORKSPACE_KEYED_MAP.test(key))
    changed ||= wire !== item || wiredKey !== key
    next[wiredKey] = wire
  }
  return changed ? next : value
}
