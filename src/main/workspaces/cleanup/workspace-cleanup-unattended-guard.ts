import { resolveHostOwnedSetting } from '../../../shared/settings/host-owned-settings'
import type { WorkspaceCleanupRunTrigger } from '../../../shared/workspace-cleanup/workspace-cleanup-run'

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
 * A folder workspace's worktrees go together or not at all, so its members share one answer: the
 * switch is read right before the group's first removal, and the rest follow it. A standalone
 * workspace keeps reading the switch before its own removal.
 */
export function createFolderDeletionGuards(): (
  folderKey: string | null | undefined,
  mayDelete: DeletionGuard | undefined
) => DeletionGuard | undefined {
  const answers = new Map<string, boolean>()
  return (folderKey, mayDelete) => {
    if (!folderKey || !mayDelete) {
      return mayDelete
    }
    return () => {
      const known = answers.get(folderKey)
      if (known !== undefined) {
        return known
      }
      const answer = mayDelete()
      answers.set(folderKey, answer)
      return answer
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
