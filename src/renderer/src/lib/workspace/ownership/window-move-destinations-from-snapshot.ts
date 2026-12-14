import { translate } from '@/i18n/i18n'
import { projectGroupIdFromRepoId } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowOwnershipSnapshot
} from '../../../../../shared/window-ownership/window-claims'
import type {
  WindowMoveDestination,
  WindowMoveDestinationsResult
} from '../../../../../shared/window-ownership/window-ownership-contracts'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'

export type ResolveWindowMoveDestinationsOptions = {
  readonly hasDesktopWindowRpc: boolean
  readonly hydrated: boolean
  readonly isBotHome?: boolean
  readonly enclosingProjectWindow?: {
    readonly windowKey: string
    readonly label: string
  } | null
}

/**
 * Derive window menu actions synchronously from the renderer's hydrated ownership snapshot so
 * context menus never wait on IPC or shift items; main still validates claims on click.
 */
export function resolveWindowMoveDestinationsFromSnapshot(
  item: WindowClaim,
  snapshot: WindowOwnershipSnapshot,
  options: ResolveWindowMoveDestinationsOptions
): WindowMoveDestinationsResult | null {
  if (!options.hasDesktopWindowRpc || !options.hydrated) {
    return null
  }

  if (item.kind === 'workspace') {
    if (item.workspaceKey === FLOATING_TERMINAL_WORKTREE_ID || options.isBotHome) {
      return null
    }
    const identity = workspaceIdentityOf(item.hostId, item.workspaceKey)
    for (const entry of snapshot.claims) {
      if (
        entry.claims.some(
          (claim) =>
            claim.kind === 'bot' &&
            workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey) === identity
        )
      ) {
        return null
      }
    }

    const currentOwnerWindowKey = snapshot.ownerByWorkspace[identity] ?? MAIN_WINDOW_KEY
    const directEntry = snapshot.claims.find((entry) =>
      entry.claims.some(
        (claim) =>
          claim.kind === 'workspace' &&
          workspaceIdentityOf(claim.hostId, claim.workspaceKey) === identity
      )
    )
    const alreadySoleClaimOfOwnWindow = Boolean(directEntry && directEntry.claims.length === 1)
    const destinations: WindowMoveDestination[] = []
    if (directEntry && directEntry.windowKey !== MAIN_WINDOW_KEY) {
      const enclosing = options.enclosingProjectWindow
      if (
        enclosing &&
        enclosing.windowKey !== MAIN_WINDOW_KEY &&
        enclosing.windowKey !== directEntry.windowKey
      ) {
        destinations.push({
          kind: 'project',
          windowKey: enclosing.windowKey,
          label: enclosing.label,
          action: 'release',
          releaseWindowKey: directEntry.windowKey
        })
      } else {
        destinations.push({
          kind: 'main',
          windowKey: MAIN_WINDOW_KEY,
          label: translate('sidebar.windowMenu.mainWindow', 'Main Window'),
          action: 'release',
          releaseWindowKey: directEntry.windowKey
        })
      }
    }

    return {
      currentOwnerWindowKey,
      canOpenInNewWindow: !alreadySoleClaimOfOwnWindow,
      destinations
    }
  }

  if (item.kind === 'project') {
    if (projectGroupIdFromRepoId(item.repoId) !== null) {
      return null
    }
    const directEntry = snapshot.claims.find((entry) =>
      entry.claims.some(
        (claim) =>
          claim.kind === 'project' && claim.hostId === item.hostId && claim.repoId === item.repoId
      )
    )
    const alreadySoleClaimOfOwnWindow = Boolean(directEntry && directEntry.claims.length === 1)
    const destinations: WindowMoveDestination[] =
      directEntry && directEntry.windowKey !== MAIN_WINDOW_KEY
        ? [
            {
              kind: 'main',
              windowKey: MAIN_WINDOW_KEY,
              label: translate('sidebar.windowMenu.mainWindow', 'Main Window'),
              action: 'release',
              releaseWindowKey: directEntry.windowKey
            }
          ]
        : []

    return {
      currentOwnerWindowKey: directEntry?.windowKey ?? MAIN_WINDOW_KEY,
      canOpenInNewWindow: !alreadySoleClaimOfOwnWindow,
      destinations
    }
  }

  return null
}
