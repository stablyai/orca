import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { findRepoOfTwinSafeWorktree } from '@/store/repos/repo-host-identity'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'

type WorktreeRepoRef = Pick<
  Worktree,
  'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId' | 'taskFolderRoot'
>

export function isFolderWorkspaceDelete(
  repos: readonly Repo[],
  worktree: WorktreeRepoRef | null | undefined
): boolean {
  if (!worktree || worktree.taskFolderRoot) {
    return false
  }
  // Why by host: a folder verdict skips the uncommitted-change checks.
  const repo = findRepoOfTwinSafeWorktree(repos, worktree)
  return repo ? isFolderRepo(repo) : false
}

export function countFolderWorkspaceDeletes(
  repos: readonly Repo[],
  worktrees: readonly WorktreeRepoRef[]
): number {
  return worktrees.filter((item) => isFolderWorkspaceDelete(repos, item)).length
}

type DeleteRemovalScope = 'folder' | 'mixed' | 'git'

function getDeleteRemovalScope(deleteCount: number, folderDeleteCount: number): DeleteRemovalScope {
  if (deleteCount > 0 && folderDeleteCount === deleteCount) {
    return 'folder'
  }
  return folderDeleteCount > 0 && folderDeleteCount < deleteCount ? 'mixed' : 'git'
}

// Templates use <target/> (filled with the workspace name) or <target>…</target> and <descendants>…</descendants>.
function getBatchDeleteDescription(
  count: number,
  scope: DeleteRemovalScope,
  t: Translate = translate
): string {
  if (scope === 'folder') {
    return t(
      'auto.components.sidebar.DeleteWorktreeDialog.removeBatchFolder',
      'Remove <target>{{count}} workspaces</target> from Orca. Project folders on disk will not be deleted.',
      {
        count,
        defaultValue_one:
          'Remove <target>{{count}} workspace</target> from Orca. Project folders on disk will not be deleted.'
      }
    )
  }
  if (scope === 'mixed') {
    return t(
      'auto.components.sidebar.DeleteWorktreeDialog.removeBatchMixed',
      'Remove <target>{{count}} workspaces</target> from Orca. Git worktrees will also be removed from git and disk; folder workspaces will only remove the Orca workspace entry.',
      {
        count,
        defaultValue_one:
          'Remove <target>{{count}} workspace</target> from Orca. Git worktrees will also be removed from git and disk; folder workspaces will only remove the Orca workspace entry.'
      }
    )
  }
  return t(
    'auto.components.sidebar.DeleteWorktreeDialog.removeBatchGit',
    'Deletes {{count}} worktrees and their branches (kept if unmerged).',
    {
      count,
      defaultValue_one: 'Deletes {{count}} worktree and its branch (kept if unmerged).'
    }
  )
}

/** The cloud VMs a deletion destroys, and whether every deleted workspace is on one. */
type CloudVmLoss = { vmCount: number; coversAllTargets: boolean }

export function removesCloudVmSentence(name: string, t: Translate): string {
  return t(
    'auto.components.sidebar.RemoveFolderDialog.removeDescriptionCloudVm',
    'This removes {{name}} from Orca and deletes its cloud VM. Anything you haven’t pushed will be lost.',
    { name }
  )
}

export function cloudVmsTooSentence(vmCount: number, t: Translate): string {
  return t(
    'worktree.delete.cloudVmsToo',
    '{{count}} cloud VMs are deleted too. Anything on them you haven’t pushed will be lost.',
    {
      count: vmCount,
      defaultValue_one: 'A cloud VM is deleted too. Anything on it you haven’t pushed will be lost.'
    }
  )
}

function withCloudVmLoss(description: string, { vmCount }: CloudVmLoss, t: Translate): string {
  return vmCount === 0 ? description : `${description} ${cloudVmsTooSentence(vmCount, t)}`
}

function getBatchCloudVmDescription(
  args: { worktreeCount: number; cloudVmLoss: CloudVmLoss },
  scope: DeleteRemovalScope,
  t: Translate
): string | null {
  const { vmCount, coversAllTargets } = args.cloudVmLoss
  if (vmCount > 0 && coversAllTargets) {
    return t(
      'worktree.delete.cloudVmBatch',
      'Deletes these workspaces and their cloud VMs. Anything you haven’t pushed will be lost.',
      {
        count: vmCount,
        defaultValue_one:
          'Deletes these workspaces and their cloud VM. Anything you haven’t pushed will be lost.'
      }
    )
  }
  if (vmCount === 1 && scope === 'git') {
    return t(
      'worktree.delete.cloudVmMixed',
      'Deletes {{count}} worktrees and a cloud VM, with anything on it you haven’t pushed. Other branches are kept if unmerged.',
      {
        count: args.worktreeCount,
        defaultValue_one:
          'Deletes {{count}} worktree and a cloud VM, with anything on it you haven’t pushed. Other branches are kept if unmerged.'
      }
    )
  }
  return null
}

function taskDeletionDescription(multiple: boolean, t: Translate): string {
  return multiple
    ? t(
        'worktree.delete.taskBatchDescription',
        'Removes these workspaces from Orca and deletes their Git worktrees, including ignored files. Original repositories and linked folders are kept.'
      )
    : t(
        'worktree.delete.taskDescription',
        'Deletes all worktrees in this workspace from disk, including ignored files. Original repositories and linked folders are kept.'
      )
}

function getDeleteWorktreeDialogCopy(
  args: {
    isBatchDelete: boolean
    worktreeCount: number
    folderWorkspaceDeleteCount: number
    isFolderWorkspaceDelete: boolean
    hasTaskFolder?: boolean
    cloudVmLoss: CloudVmLoss
  },
  t: Translate = translate
): {
  targetClassName: string
  description: string
  mainWorktreeBlocker: string
} {
  const { cloudVmLoss } = args
  const batchScope = getDeleteRemovalScope(args.worktreeCount, args.folderWorkspaceDeleteCount)
  const cloudVmDescription = args.isBatchDelete
    ? getBatchCloudVmDescription(args, args.hasTaskFolder ? 'mixed' : batchScope, t)
    : cloudVmLoss.vmCount > 0
      ? t(
          'worktree.delete.cloudVmSingle',
          'Deletes this workspace and its cloud VM. Anything you haven’t pushed will be lost.'
        )
      : null
  const description = args.hasTaskFolder
    ? taskDeletionDescription(args.isBatchDelete, t)
    : args.isBatchDelete
      ? getBatchDeleteDescription(args.worktreeCount, batchScope, t)
      : args.isFolderWorkspaceDelete
        ? t(
            'auto.components.sidebar.DeleteWorktreeDialog.removeSingleFolderFromOrca',
            'Removes it from Orca. The folder on disk is kept.'
          )
        : t(
            'auto.components.sidebar.DeleteWorktreeDialog.deleteSingleWorktreeAndBranch',
            'Deletes this workspace from disk. Merged branches are deleted too.'
          )
  return {
    targetClassName: args.isBatchDelete
      ? 'font-medium text-foreground'
      : 'break-all font-medium text-foreground',
    description: cloudVmDescription ?? withCloudVmLoss(description, cloudVmLoss, t),
    mainWorktreeBlocker: args.isFolderWorkspaceDelete
      ? t(
          'auto.components.sidebar.DeleteWorktreeDialog.removeFolderProjectInstead',
          'Remove the folder project instead of deleting this workspace.'
        )
      : t(
          'auto.components.sidebar.DeleteWorktreeDialog.gitBlocksMainWorktree',
          'Git does not allow removing the main worktree.'
        )
  }
}

type LineageDeleteArgs = {
  childWorkspaceCount: number
  keepChildren: boolean
  isFolderWorkspaceDelete: boolean
  hasTaskFolder?: boolean
  deleteTargetCount: number
  folderWorkspaceDeleteCount: number
}

function getDeleteWorktreeLineageDialogDescription(
  args: LineageDeleteArgs & { cloudVmLoss: CloudVmLoss },
  t: Translate = translate
): string | null {
  const { cloudVmLoss } = args
  if (!args.keepChildren && cloudVmLoss.vmCount === 1 && cloudVmLoss.coversAllTargets) {
    return t(
      'worktree.delete.cloudVmChildren',
      'Also deletes {{count}} child workspaces and their cloud VM. Anything you haven’t pushed will be lost.',
      {
        count: args.childWorkspaceCount,
        defaultValue_one:
          'Also deletes {{count}} child workspace and its cloud VM. Anything you haven’t pushed will be lost.'
      }
    )
  }
  const description = getLineageDeleteDescription(args, t)
  return description && withCloudVmLoss(description, cloudVmLoss, t)
}

function getLineageDeleteDescription(args: LineageDeleteArgs, t: Translate): string | null {
  const count = args.childWorkspaceCount
  if (args.keepChildren) {
    // Folder and task parents keep their own single-delete copy.
    return args.isFolderWorkspaceDelete || args.hasTaskFolder
      ? null
      : t(
          'auto.components.sidebar.DeleteWorktreeDialog.keepsChildren',
          'Keeps {{count}} child workspaces.',
          {
            count,
            defaultValue_one: 'Keeps {{count}} child workspace.'
          }
        )
  }
  if (args.hasTaskFolder) {
    return taskDeletionDescription(true, t)
  }
  const scope = getDeleteRemovalScope(args.deleteTargetCount, args.folderWorkspaceDeleteCount)
  if (scope === 'folder') {
    return t(
      'auto.components.sidebar.DeleteWorktreeDialog.removeWithChildrenFolder',
      'Removes this workspace and {{count}} children from Orca. Folders on disk are kept.',
      {
        count,
        defaultValue_one:
          'Removes this workspace and {{count}} child from Orca. Folders on disk are kept.'
      }
    )
  }
  if (scope === 'mixed') {
    return t(
      'auto.components.sidebar.DeleteWorktreeDialog.removeWithChildrenMixed',
      'Removes this workspace and {{count}} children from Orca. Git worktrees and merged branches are deleted from disk; folder workspaces stay on disk.',
      {
        count,
        defaultValue_one:
          'Removes this workspace and {{count}} child from Orca. Git worktrees and merged branches are deleted from disk; folder workspaces stay on disk.'
      }
    )
  }
  return t(
    'auto.components.sidebar.DeleteWorktreeDialog.alsoDeletesChildren',
    'Also deletes {{count}} child workspaces.',
    { count, defaultValue_one: 'Also deletes {{count}} child workspace.' }
  )
}

type DeleteCopyArgs = Omit<Parameters<typeof getDeleteWorktreeDialogCopy>[0], 'cloudVmLoss'>

/** One copy for each number of cloud VMs that can go, from none to all. */
export function getDeleteQuestionCopies(
  args: DeleteCopyArgs,
  /** Null when the children aren't part of the question. */
  lineage: LineageDeleteArgs | null,
  atRisk: CloudVmLoss,
  t: Translate
): ReturnType<typeof getDeleteWorktreeDialogCopy>[] {
  return Array.from({ length: atRisk.vmCount + 1 }, (_, vmCount) => {
    const cloudVmLoss = {
      vmCount,
      coversAllTargets: atRisk.coversAllTargets && vmCount === atRisk.vmCount
    }
    const copy = getDeleteWorktreeDialogCopy({ ...args, cloudVmLoss }, t)
    const lineageDescription =
      lineage && getDeleteWorktreeLineageDialogDescription({ ...lineage, cloudVmLoss }, t)
    return { ...copy, description: lineageDescription || copy.description }
  })
}

export function getDeleteWorktreeDialogTitle(
  args: {
    isBatchDelete: boolean
    name: string
    worktreeCount: number
  },
  t: Translate = translate
): string {
  const { name } = args
  if (args.isBatchDelete) {
    return t('worktree.delete.batchTitle', 'Delete {{count}} workspaces?', {
      count: args.worktreeCount
    })
  }
  return t('worktree.delete.singleTitle', 'Delete {{name}}?', { name })
}

export function getTaskDeletionReview(
  deleteTargets: readonly Worktree[],
  gitStatusByWorktreeIdentity: ReadonlyMap<string, readonly unknown[] | null>,
  t: Translate
): { taskWarning: string | null; taskBlocked: boolean } {
  const taskStatuses = deleteTargets
    .filter((target) => target.taskFolderRoot)
    .map((target) => gitStatusByWorktreeIdentity.get(getWorktreeHostIdentity(target)))
  const taskWarning = taskStatuses.some((entries) => entries?.length)
    ? t(
        'worktree.delete.taskChanges',
        'Commit or stash changes in each repository before deleting.'
      )
    : taskStatuses.includes(null)
      ? t(
          'worktree.delete.taskUnavailable',
          'Orca couldn’t check every repository. Restore missing checkouts to their original paths and try again.'
        )
      : null
  const taskBlocked = taskWarning !== null || taskStatuses.includes(undefined)

  return { taskWarning, taskBlocked }
}
