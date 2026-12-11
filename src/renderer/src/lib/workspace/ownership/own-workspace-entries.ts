// A per-workspace record as this window's own: without a teammate's workspace it only shows. Their
// tabs and terminals are theirs, so a walk over every workspace (kill all, quit, hibernate, publish,
// rename) reads through here; a keyed read needs nothing.
import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'

export function isOwnWorkspaceKey(key: string): boolean {
  return !isPersonWorkspaceKey(key)
}

export function ownWorkspaceEntries<T>(record: Readonly<Record<string, T>>): [string, T][] {
  return Object.entries(record).filter(([key]) => isOwnWorkspaceKey(key))
}

export function ownWorkspaceValues<T>(record: Readonly<Record<string, T>>): T[] {
  return ownWorkspaceEntries(record).map(([, value]) => value)
}

/** The other side: only a teammate's viewed workspaces, for an act that must refuse what they hold. */
export function viewedWorkspaceEntries<T>(record: Readonly<Record<string, T>>): [string, T][] {
  return Object.entries(record).filter(([key]) => isPersonWorkspaceKey(key))
}

export function ownWorkspaceKeys(record: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(record).filter(isOwnWorkspaceKey)
}

export function filterOwnWorkspaceKeys(keys: Iterable<string>): string[] {
  const own: string[] = []
  for (const key of keys) {
    if (isOwnWorkspaceKey(key)) {
      own.push(key)
    }
  }
  return own
}
