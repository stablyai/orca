import type { PersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'

const VIEW_OWNER_PREFIX = 'teammate-view:'

/** The projection's owner name for a view: its ledgers (close and focus intents) stay its own. */
export function teammateViewOwner(key: PersonWorkspaceKey): string {
  return `${VIEW_OWNER_PREFIX}${key}`
}

/** A view's owner name is no host: a teammate's own workspace runs on this computer, in its Home. */
export function isTeammateViewOwner(owner: string): boolean {
  return owner.startsWith(VIEW_OWNER_PREFIX)
}
