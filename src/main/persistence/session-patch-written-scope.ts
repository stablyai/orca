import { isWorkspaceSessionRecord } from '../../shared/workspace-session/workspace-session-host-records'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'
import type { WrittenWorkspaceScope } from './loading-store/workspace-sessions/workspace-session-write-listeners'
import { addKey, keyedBy } from './window-session-written-workspaces'

/**
 * The workspaces, and refs naming more, changed by a top-level WorkspaceSessionPatch against `stored`.
 * Undefined when any changed field or key can only be placed by a whole reload.
 */
export function sessionPatchWrittenScope(
  stored: WorkspaceSessionState,
  patch: WorkspaceSessionPatch
): WrittenWorkspaceScope | undefined {
  const fields = Object.keys(patch)
  if (fields.length === 0) {
    return undefined
  }
  const written = { workspaces: new Set<string>(), refs: new Set<string>() }
  const storedFields: Readonly<Record<string, unknown>> = stored
  const patchFields: Readonly<Record<string, unknown>> = patch
  for (const field of fields) {
    const kind = keyedBy(field)
    if (kind === 'none') {
      continue
    }
    if (kind === 'whole') {
      return undefined
    }
    const prevValue = storedFields[field]
    const nextValue = patchFields[field]
    if (prevValue === nextValue) {
      continue
    }
    if (
      (prevValue !== undefined && !isWorkspaceSessionRecord(prevValue)) ||
      (nextValue !== undefined && !isWorkspaceSessionRecord(nextValue))
    ) {
      return undefined
    }
    const prevRec = prevValue ?? {}
    const nextRec = nextValue ?? {}
    for (const key of new Set([...Object.keys(prevRec), ...Object.keys(nextRec)])) {
      const before = prevRec[key]
      const after = nextRec[key]
      if (before === after) {
        continue
      }
      if (kind === 'workspace-claim') {
        if (Object.hasOwn(prevRec, key) !== Object.hasOwn(nextRec, key)) {
          written.workspaces.add(key)
        }
        continue
      }
      if (!addKey(written, kind, key, [after, before])) {
        return undefined
      }
    }
  }
  return written.refs.size > 0 ? written : { workspaces: written.workspaces }
}
