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
