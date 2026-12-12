import type { RecipeEnvironmentDescription } from '../../../shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { isWorkspaceOwnedBySomeoneElse } from '../../../shared/workspace-view/workspace-creator-visibility'
import { worktreeIdentityKey } from '../../../shared/worktree/id'

/** Only this desktop knows which workspaces live on VMs it created; the server's rows can't say. */
function stampRecipeEnvironment(
  row: MobileRelayServerWorktreeRow,
  environment: RecipeEnvironmentDescription | undefined
): MobileRelayServerWorktreeRow {
  if (environment) {
    return { ...row, recipeEnvironment: environment }
  }
  // Only this desktop may say a row's VM is its own; drop the field if the server sent one.
  if ('recipeEnvironment' in row) {
    const { recipeEnvironment: _serverClaim, ...rest } = row
    return { ...rest, hostId: row.hostId }
  }
  return row
}

/** Stamp desktop-only knowledge: mark other-client rows without dropping them, and include browser/chat activity. */
function stampDesktopSidebarView(
  row: MobileRelayServerWorktreeRow,
  otherClient: boolean,
  active: boolean
): MobileRelayServerWorktreeRow {
  if (!otherClient && !active) {
    return row
  }
  return {
    ...row,
    ...(otherClient ? { desktopOtherClient: true } : {}),
    ...(active ? { hasHostSidebarActivity: true } : {})
  }
}

type Stamped = {
  otherClient: boolean
  active: boolean
  environment: RecipeEnvironmentDescription | undefined
  row: MobileRelayServerWorktreeRow
}

// Keyed by the cached source row, so it lives only as long as the desktop holds that row.
const lastStamped = new WeakMap<MobileRelayServerWorktreeRow, Stamped>()

/**
 * Stamps one read's rows with the desktop's own knowledge. An unchanged row whose desktop inputs are
 * unchanged gets its last stamped object back, so identity-keyed hashing downstream skips it.
 */
export function relayRowStamper(
  environmentId: string,
  desktopDeviceIds: ReadonlyMap<string, string>,
  sessionActivity: ReadonlySet<string>,
  recipeEnvironments: ReadonlyMap<string, RecipeEnvironmentDescription> | undefined
): (row: MobileRelayServerWorktreeRow) => MobileRelayServerWorktreeRow {
  return (row) => {
    const id = typeof row.worktreeId === 'string' ? row.worktreeId : undefined
    const otherClient = isWorkspaceOwnedBySomeoneElse(
      { creatorProvenance: row.creatorProvenance, runtimeOwnerEnvironmentId: environmentId },
      desktopDeviceIds
    )
    const active = id !== undefined && sessionActivity.has(worktreeIdentityKey(id))
    const environment = id !== undefined ? recipeEnvironments?.get(id) : undefined
    const last = lastStamped.get(row)
    // Recipe lookups may build new descriptions per read, so they compare by value.
    if (
      last?.otherClient === otherClient &&
      last.active === active &&
      last.environment?.name === environment?.name &&
      last.environment?.destroys === environment?.destroys
    ) {
      return last.row
    }
    const stamped = stampRecipeEnvironment(
      stampDesktopSidebarView(row, otherClient, active),
      environment
    )
    lastStamped.set(row, { otherClient, active, environment, row: stamped })
    return stamped
  }
}
