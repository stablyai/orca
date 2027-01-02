import React from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const WorktreeMetaDialog = lazyWithRetry(
  () => import('./workspace-card/metadata/WorktreeMetaDialog')
)
const RemoveFolderDialog = lazyWithRetry(
  () => import('./workspace-actions/deletion/RemoveFolderDialog')
)
const DeleteThreadDialog = lazyWithRetry(
  () => import('./workspace-actions/deletion/DeleteThreadDialog')
)
const SleepTwinWorkspaceDialog = lazyWithRetry(
  () => import('./workspace-actions/sleep/SleepTwinWorkspaceDialog')
)
const WorktreeVisibilityDialog = lazyWithRetry(
  () => import('./workspace-visibility/dialog/WorktreeVisibilityDialog')
)
const ForgetSshWorkspaceDialog = lazyWithRetry(
  () => import('./workspace-actions/deletion/ForgetSshWorkspaceDialog')
)
const WslDriveUncConversionDialog = lazyWithRetry(
  () => import('../wsl-drive-project/WslDriveUncConversionDialog')
)
const ClaudeCloudSessionDialog = lazyWithRetry(
  () => import('../claude-cloud/ClaudeCloudSessionDialog')
)

/** Sidebar modal flows, hosted at the app root: Settings opens some while no sidebar is mounted. */
export function SidebarModalHost(): React.JSX.Element {
  const activeModal = useAppStoreKey('activeModal')
  return (
    <React.Suspense fallback={null}>
      {activeModal === 'edit-meta' ? <WorktreeMetaDialog /> : null}
      {activeModal === 'confirm-remove-folder' ? <RemoveFolderDialog /> : null}
      {activeModal === 'delete-thread' ? <DeleteThreadDialog /> : null}
      {activeModal === 'confirm-sleep-twin' ? <SleepTwinWorkspaceDialog /> : null}
      {activeModal === 'worktree-visibility' ? <WorktreeVisibilityDialog /> : null}
      {activeModal === 'forget-ssh-workspace' ? <ForgetSshWorkspaceDialog /> : null}
      {activeModal === 'wsl-drive-unc-convert' ? <WslDriveUncConversionDialog /> : null}
      {activeModal === 'claude-cloud-session' ? <ClaudeCloudSessionDialog /> : null}
    </React.Suspense>
  )
}
