import { resolveHostOwnedSetting } from '#shared/settings/host-owned-settings'
import type { WorkspaceCleanupRunTrigger } from '#shared/workspace-cleanup/workspace-cleanup-run'

// Runs no person started: launch (also after an update), the hourly pass, and the one a rule or repo change queues.
const UNATTENDED_TRIGGERS: ReadonlySet<WorkspaceCleanupRunTrigger> = new Set([
  'startup',
  'hourly',
  'settings'
])

export type WorkspaceCleanupDeletionGuard = {
  settings: Readonly<Record<string, unknown>>
  trigger: WorkspaceCleanupRunTrigger
}

type DeletionGuard = () => boolean

/**
 * A folder workspace's worktrees go together or not at all. Until its first member is gone, every
 * check reads the switch, so turning it off while a removal waits its turn still holds the group.
 * Once one is gone the rest follow, and once one is held the rest are held. A standalone workspace
 * always reads the switch.
 */
export function createFolderDeletionGuards(): {
  guardFor: (
    folderKey: string | null | undefined,
    mayDelete: DeletionGuard | undefined
  ) => DeletionGuard | undefined
  memberRemoved: (folderKey: string) => void
} {
  const settled = new Map<string, boolean>()
  return {
    guardFor: (folderKey, mayDelete) => {
      if (!folderKey || !mayDelete) {
        return mayDelete
      }
      return () => {
        const known = settled.get(folderKey)
        if (known !== undefined) {
          return known
        }
        const answer = mayDelete()
        if (!answer) {
          settled.set(folderKey, false)
        }
        return answer
      }
    },
    memberRemoved: (folderKey) => {
      settled.set(folderKey, true)
    }
  }
}

/** Run rules now and the CLI always may delete; any other run only when the person opted in. */
export function mayDeleteWorkspacesOnTrigger({
  settings,
  trigger
}: WorkspaceCleanupDeletionGuard): boolean {
  return (
    !UNATTENDED_TRIGGERS.has(trigger) ||
    resolveHostOwnedSetting(settings, 'workspaceCleanupUnattendedDeletion')
  )
}
