import React from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/hooks/use-latched-open'
import { useTranslate } from '@/i18n/use-translate'
import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { NewExternalWorktreesInboxActionState } from '../listing/new-external-worktrees-inbox-actions'
import type { ProjectGroupDialogs } from './use-project-group-dialogs'

const LazyProjectGroupNameDialog = lazyWithRetry(
  () =>
    import('./ProjectGroupNameDialog').then((module) => ({
      default: module.ProjectGroupNameDialog
    })),
  { reloadKey: 'project-group-name-dialog' }
)

const LazyProjectGroupIconDialog = lazyWithRetry(
  () =>
    import('./ProjectGroupIconDialog').then((module) => ({
      default: module.ProjectGroupIconDialog
    })),
  { reloadKey: 'project-group-icon-dialog' }
)

const LazySuppressExternalWorktreeInboxDialog = lazyWithRetry(
  () => import('../listing/SuppressExternalWorktreeInboxDialog'),
  { reloadKey: 'suppress-external-worktree-inbox-dialog' }
)

const LazyProjectGroupDeleteDialog = lazyWithRetry(
  () =>
    import('./ProjectGroupDeleteDialog').then((module) => ({
      default: module.ProjectGroupDeleteDialog
    })),
  { reloadKey: 'project-group-delete-dialog' }
)

export function SidebarWorktreeListDialogs({
  dialogs,
  repos,
  suppressExternalWorktreeInboxRepoKey,
  setSuppressExternalWorktreeInboxRepoKey,
  newExternalWorktreeInboxActionState,
  onConfirmSuppressExternalWorktreeInbox,
  onOpenWorktreeVisibility
}: {
  dialogs: ProjectGroupDialogs
  repos: readonly Repo[]
  suppressExternalWorktreeInboxRepoKey: string | null
  setSuppressExternalWorktreeInboxRepoKey: (repoId: string | null) => void
  newExternalWorktreeInboxActionState: ReadonlyMap<string, NewExternalWorktreesInboxActionState>
  onConfirmSuppressExternalWorktreeInbox: () => void
  onOpenWorktreeVisibility: (repo: Repo) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { nameDialog, setNameDialog, deleteDialog, setDeleteDialog, iconDialog } = dialogs
  const hasOpenedIconDialog = useLatchedOpen(iconDialog.target !== null)
  const hasOpenedNameDialog = useLatchedOpen(nameDialog !== null)
  const suppressedRepo = repos.find(
    (repo) => getRepoHostIdentity(repo) === suppressExternalWorktreeInboxRepoKey
  )
  const hasOpenedSuppressDialog = useLatchedOpen(suppressExternalWorktreeInboxRepoKey !== null)
  const hasOpenedDeleteDialog = useLatchedOpen(deleteDialog !== null)

  return (
    <>
      {hasOpenedNameDialog ? (
        <React.Suspense fallback={null}>
          <LazyProjectGroupNameDialog
            open={nameDialog !== null}
            title={
              nameDialog?.type === 'rename'
                ? t('auto.components.sidebar.WorktreeList.f9dc6cc5d3', 'Rename Project Group')
                : t('auto.components.sidebar.WorktreeList.13757c053c', 'New Project Group')
            }
            description={
              nameDialog?.type === 'rename'
                ? t(
                    'auto.components.sidebar.WorktreeList.bc1460beb3',
                    'Update the group name shown in the sidebar.'
                  )
                : t(
                    'auto.components.sidebar.WorktreeList.d880ea0744',
                    'Create a group and move this project into it.'
                  )
            }
            initialName={
              nameDialog?.type === 'rename'
                ? nameDialog.currentName
                : nameDialog
                  ? t(
                      'auto.components.sidebar.ProjectGroupNameDialog.defaultGroupName',
                      '{{name}} group',
                      { name: nameDialog.repo.displayName }
                    )
                  : ''
            }
            confirmLabel={
              nameDialog?.type === 'rename'
                ? t('auto.components.sidebar.ProjectGroupNameDialog.rename', 'Rename')
                : t('auto.components.sidebar.ProjectGroupNameDialog.create', 'Create')
            }
            onOpenChange={(open) => {
              if (!open) {
                setNameDialog(null)
              }
            }}
            onSubmit={dialogs.handleSubmitProjectGroupName}
          />
        </React.Suspense>
      ) : null}
      {hasOpenedIconDialog ? (
        <React.Suspense fallback={null}>
          <LazyProjectGroupIconDialog
            open={iconDialog.target !== null}
            groupName={iconDialog.target?.groupName ?? ''}
            icon={iconDialog.icon}
            onOpenChange={(open) => {
              if (!open) {
                iconDialog.close()
              }
            }}
            onSetIcon={iconDialog.setIcon}
          />
        </React.Suspense>
      ) : null}
      {hasOpenedSuppressDialog ? (
        <React.Suspense fallback={null}>
          <LazySuppressExternalWorktreeInboxDialog
            open={suppressExternalWorktreeInboxRepoKey !== null}
            repoDisplayName={suppressedRepo?.displayName ?? ''}
            pending={
              suppressExternalWorktreeInboxRepoKey
                ? (newExternalWorktreeInboxActionState.get(suppressExternalWorktreeInboxRepoKey)
                    ?.pending ?? false)
                : false
            }
            onOpenChange={(open) => {
              if (!open) {
                setSuppressExternalWorktreeInboxRepoKey(null)
              }
            }}
            onConfirm={onConfirmSuppressExternalWorktreeInbox}
            onOpenRecovery={() => {
              setSuppressExternalWorktreeInboxRepoKey(null)
              if (suppressedRepo) {
                onOpenWorktreeVisibility(suppressedRepo)
              }
            }}
          />
        </React.Suspense>
      ) : null}
      {hasOpenedDeleteDialog ? (
        <React.Suspense fallback={null}>
          <LazyProjectGroupDeleteDialog
            open={deleteDialog !== null}
            groupName={deleteDialog?.groupName ?? ''}
            projectCount={dialogs.deleteProjectCount}
            projectNames={dialogs.deleteProjectNames}
            touchesRecipeVm={dialogs.deleteTouchesRecipeVm}
            removeContainedProjects={dialogs.removeContainedProjects}
            onRemoveContainedProjectsChange={(removeContainedProjects) => {
              setDeleteDialog((current) =>
                current ? { ...current, removeContainedProjects } : current
              )
            }}
            onOpenChange={(open) => {
              if (!open) {
                setDeleteDialog(null)
              }
            }}
            onConfirm={dialogs.handleConfirmDeleteProjectGroup}
            unsavedTargets={dialogs.deleteUnsavedTargets}
          />
        </React.Suspense>
      ) : null}
    </>
  )
}
