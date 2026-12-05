import React from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type { AppState } from '@/store/types'

const WorktreeMetaDialog = lazyWithRetry(
  () => import('./workspace-card/metadata/WorktreeMetaDialog')
)
const RemoveFolderDialog = lazyWithRetry(
  () => import('./workspace-actions/deletion/RemoveFolderDialog')
)
const SleepTwinWorkspaceDialog = lazyWithRetry(
  () => import('./workspace-actions/sleep/SleepTwinWorkspaceDialog')
)
const WorktreeVisibilityDialog = lazyWithRetry(
  () => import('./workspace-visibility/dialog/WorktreeVisibilityDialog')
)
const OrcaYamlTrustDialog = lazyWithRetry(
  () => import('./workspace-creation/hook-trust/OrcaYamlTrustDialog')
)
const ForgetSshWorkspaceDialog = lazyWithRetry(
  () => import('./workspace-actions/deletion/ForgetSshWorkspaceDialog')
)
const AgentTaskGroupDialog = lazyWithRetry(
  () => import('./workspace-card/task-groups/AgentTaskGroupDialog')
)

/** Sidebar-owned modal flows mounted outside the clipped sidebar shell only while active. */
export function SidebarModalHost({
  activeModal
}: {
  activeModal: AppState['activeModal']
}): React.JSX.Element {
  return (
    <React.Suspense fallback={null}>
      {activeModal === 'edit-meta' ? <WorktreeMetaDialog /> : null}
      {activeModal === 'confirm-remove-folder' ? <RemoveFolderDialog /> : null}
      {activeModal === 'confirm-sleep-twin' ? <SleepTwinWorkspaceDialog /> : null}
      {activeModal === 'worktree-visibility' ? <WorktreeVisibilityDialog /> : null}
      {activeModal === 'confirm-orca-yaml-hooks' ? <OrcaYamlTrustDialog /> : null}
      {activeModal === 'forget-ssh-workspace' ? <ForgetSshWorkspaceDialog /> : null}
      {activeModal === 'agent-task-group' ? <AgentTaskGroupDialog /> : null}
    </React.Suspense>
  )
}
