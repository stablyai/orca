import { useCallback } from 'react'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { getRepoWorkspaceCreationTargetHint } from '@/lib/workspace/creation/project-host-workspace-target'
import { resolveReviewRepository } from '@/lib/source-control/review/review-owner'
import {
  createWorktreeContextMenuDeleteIntent,
  deferWorktreeContextMenuDeleteIntent
} from './worktree-context-menu-delete-intent'
import { failProjectGroupCreate } from '../../worktree-list/rows/project-group-create-failure'
import { runSleepWorktrees } from '../sleep/sleep-worktree-flow'
import { collectTwinHostsAlsoSlept } from '../sleep/sleep-twin-confirmation'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import { translate } from '@/i18n/i18n'
import { toastFailedWorkspaceChange } from '@/store/slices/worktrees/metadata/workspace-change-not-saved-toast'
import { getWorktreeRowLocalPathOpenOwner } from '@/lib/workspace/ownership/worktree-row-open-in-owner'
import {
  canCreateChildWorktree,
  planWorkspaceStatusAssignment,
  preserveDeleteSiblingPosition,
  resolveWorktreeCopyBranchName
} from './worktree-context-menu-policy'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { threadDeleteTargets } from '../deletion/thread-workspace-delete'
import type { useAppStore } from '@/store/index'
import type { Repo } from '#shared/repository/repo-types'
import type { WorkspaceStatusDefinition, Worktree } from '#shared/worktree/types'
import type { WorktreeDeleteIdentity } from '../deletion/worktree-delete-request'

export type OpenedWorktreeDeleteTarget = {
  worktree: WorktreeDeleteIdentity
  folderWorkspaceId: string | null
}

function resolveChildWorktreeRepository(repos: readonly Repo[], worktree: Worktree): Repo | null {
  return resolveReviewRepository(repos, {
    ...worktree,
    // Unstamped clicked rows are local, regardless of the active workspace's owner.
    hostId:
      worktree.hostId ??
      (worktree.runtimeOwnerEnvironmentId?.trim() ? undefined : LOCAL_EXECUTION_HOST_ID)
  })
}

export function useWorktreeContextMenuCommands(args: {
  activeContextWorktrees: readonly Worktree[]
  batchDeleteWorktrees: readonly Worktree[]
  createGroupDialogActiveRef: React.MutableRefObject<boolean>
  createProjectGroup: ReturnType<typeof useAppStore.getState>['createProjectGroup']
  folderWorkspaceId: string | null
  getState: () => ReturnType<typeof useAppStore.getState>
  isMultiContext: boolean
  moveProjectToGroup: ReturnType<typeof useAppStore.getState>['moveProjectToGroup']
  onAssignWorkspaceStatus?: (worktreeKeys: readonly string[], status: string) => void
  openedDeleteTarget: OpenedWorktreeDeleteTarget | null
  openModal: ReturnType<typeof useAppStore.getState>['openModal']
  repo: Repo | null | undefined
  scopeRef: React.RefObject<HTMLDivElement | null>
  setCreateGroupDialogOpen: (open: boolean) => void
  setMenuOpenState: (open: boolean) => void
  setWorkspaceUnreadByUser: ReturnType<typeof useAppStore.getState>['setWorkspaceUnreadByUser']
  setWorktreesPinnedAndReveal: ReturnType<
    typeof useAppStore.getState
  >['setWorktreesPinnedAndReveal']
  showsUnread: boolean
  sleepableWorktrees: readonly Worktree[]
  subtreeSleepableWorktrees: readonly Worktree[]
  /** Set when the menu was opened on threads without a project only. */
  threadWorktrees: readonly Worktree[]
  updateWorktreeMeta: ReturnType<typeof useAppStore.getState>['updateWorktreeMeta']
  validParent: Worktree | null
  worktree: Worktree
  statusesForWorktree: (worktree: Worktree) => readonly WorkspaceStatusDefinition[]
}) {
  const copyableBranchName = resolveWorktreeCopyBranchName({
    worktree: args.worktree,
    repo: args.repo,
    folderWorkspaceId: args.folderWorkspaceId
  })
  const handleCopyPath = useCallback(() => {
    const owner = getWorktreeRowLocalPathOpenOwner(
      args.getState(),
      args.worktree,
      args.repo?.connectionId
    )
    void copyPathText(formatClipboardFilePath(args.worktree.path, owner))
  }, [args])
  const handleCopyName = useCallback(() => {
    void copyClipboardText({
      text: resolveWorktreeDisplayName(args.worktree),
      failureMessage: translate('browser.grabToast.copyFailed', "Couldn't copy")
    })
  }, [args])
  const handleCopyBranchName = useCallback(() => {
    if (!copyableBranchName) {
      return
    }
    void copyClipboardText({
      text: copyableBranchName,
      failureMessage: translate('browser.grabToast.copyFailed', "Couldn't copy")
    })
  }, [copyableBranchName])
  const handleCopyRenameError = useCallback(() => {
    const stored = args.worktree.firstAgentMessageRenameError
    if (!stored) {
      return
    }
    // Main keeps this app's fuller CLI output in memory; a paired server's row carries only the stored error.
    const local = (args.worktree.hostId ?? 'local') === 'local'
    void (
      local
        ? window.api.worktrees
            .getBranchRenameFailureOutput({ worktreeId: args.worktree.id })
            .catch(() => null)
        : Promise.resolve(null)
    ).then((full) =>
      copyClipboardText({
        text: full ?? stored,
        failureMessage: translate('browser.grabToast.copyFailed', "Couldn't copy")
      })
    )
  }, [args])
  const handleToggleRead = useCallback(() => {
    args.setWorkspaceUnreadByUser(
      args.worktree.id,
      !args.showsUnread,
      args.worktree.hostId ?? 'local'
    )
  }, [args])
  const handleTogglePin = useCallback(() => {
    args.setWorktreesPinnedAndReveal([args.worktree], !args.worktree.isPinned)
  }, [args])
  const handleCreateGroupFromRepo = useCallback(() => {
    if (!args.repo) {
      return
    }
    args.createGroupDialogActiveRef.current = true
    args.setCreateGroupDialogOpen(true)
  }, [args])
  const handleCreateGroupDialogOpenChange = useCallback(
    (open: boolean) => {
      args.createGroupDialogActiveRef.current = open
      args.setCreateGroupDialogOpen(open)
    },
    [args]
  )
  const handleSubmitNewProjectGroup = useCallback(
    async (name: string) => {
      if (!args.repo) {
        return
      }
      const group = await args.createProjectGroup(name, getRepoExecutionHostId(args.repo))
      if (!group) {
        failProjectGroupCreate()
      }
      await args.moveProjectToGroup(args.repo, group.id)
    },
    [args]
  )
  const handleMoveProjectToGroup = useCallback(
    (groupId: string) => {
      if (!args.repo || args.repo.projectGroupId === groupId) {
        return
      }
      void args.moveProjectToGroup(args.repo, groupId)
    },
    [args]
  )
  const handleRemoveProjectFromGroup = useCallback(() => {
    if (args.repo) {
      void args.moveProjectToGroup(args.repo, null)
    }
  }, [args])
  const handleAssignWorkspaceStatus = useCallback(
    (status: string) => {
      args.setMenuOpenState(false)
      const assignableWorktrees = args.activeContextWorktrees.filter(
        (worktree) => !isThreadHomeWorktree(worktree)
      )
      if (assignableWorktrees.length === 0) {
        return
      }
      const plan = planWorkspaceStatusAssignment(
        assignableWorktrees,
        status,
        args.statusesForWorktree,
        Boolean(args.onAssignWorkspaceStatus)
      )
      if (plan.kind === 'board-sync') {
        args.onAssignWorkspaceStatus?.(plan.worktreeKeys, status)
        return
      }
      const localWriteIds = new Set(plan.localWriteIds)
      void Promise.all(
        assignableWorktrees
          .filter((worktree) => localWriteIds.has(worktree.id))
          .map((worktree) =>
            args.updateWorktreeMeta(
              worktree.id,
              { workspaceStatus: status },
              { executionHostId: worktree.hostId ?? 'local' }
            )
          )
      ).then((results) => results.forEach(toastFailedWorkspaceChange))
    },
    [args]
  )
  const handleEditDetails = useCallback(() => {
    args.openModal('edit-meta', {
      worktreeId: args.worktree.id,
      repoId: args.worktree.repoId,
      executionHostId: args.worktree.hostId,
      currentDisplayName: args.worktree.displayName,
      currentIssue: args.worktree.linkedIssue,
      currentPR: args.worktree.linkedPR,
      currentComment: args.worktree.comment,
      focus: 'displayName'
    })
  }, [args])
  const handleNewChildWorktree = useCallback(() => {
    const state = args.getState()
    const repo = resolveChildWorktreeRepository(state.repos, args.worktree)
    if (!repo || !canCreateChildWorktree({ ...args, repo })) {
      return
    }
    args.setMenuOpenState(false)
    // Detached, bare and unborn parents (all-zero head) keep the project default base.
    const { branch, head, isBare } = args.worktree
    const hasCommit = !isBare && /[^0]/.test(head.trim())
    const parentBranch = hasCommit ? branch.trim().replace(/^refs\/heads\//, '') : ''
    args.openModal('new-workspace-composer', {
      ...(parentBranch
        ? {
            initialBaseBranch: `refs/heads/${parentBranch}`,
            initialBaseBranchStartPoint: 'parent-branch'
          }
        : {}),
      initialRepoId: repo.id,
      initialWorkspaceTarget: getRepoWorkspaceCreationTargetHint(repo, state.projectHostSetups),
      initialParentWorktreeId: args.worktree.id,
      telemetrySource: 'sidebar'
    })
  }, [args])
  const sleepWorktreesAfterMenuClose = useCallback(
    (worktrees: readonly Worktree[]) => {
      args.setMenuOpenState(false)
      const worktreeIds = worktrees.map((worktree) => worktree.id)
      // Why confirm: a twin's copies share one id, so this also sleeps copies the user didn't pick.
      const hostIds = collectTwinHostsAlsoSlept(args.getState(), worktrees)
      if (hostIds.length > 0) {
        args.openModal('confirm-sleep-twin', { worktreeIds, hostIds })
        return
      }
      window.setTimeout(() => void runSleepWorktrees(worktreeIds), 50)
    },
    [args]
  )
  const handleSleep = useCallback(() => {
    sleepWorktreesAfterMenuClose(args.sleepableWorktrees)
  }, [args.sleepableWorktrees, sleepWorktreesAfterMenuClose])
  const handleSleepSubtree = useCallback(() => {
    sleepWorktreesAfterMenuClose(args.subtreeSleepableWorktrees)
  }, [args.subtreeSleepableWorktrees, sleepWorktreesAfterMenuClose])
  // Suspend VM with active descendants: this workspace sleeps too, even idle, so its VM suspends
  // once every child session on it has stopped.
  const handleSleepSubtreeWithVm = useCallback(() => {
    sleepWorktreesAfterMenuClose([
      args.worktree,
      ...args.subtreeSleepableWorktrees.filter((target) => target.id !== args.worktree.id)
    ])
  }, [args.worktree, args.subtreeSleepableWorktrees, sleepWorktreesAfterMenuClose])
  const handleDelete = useCallback(() => {
    if (!args.openedDeleteTarget) {
      return
    }
    const { worktree, folderWorkspaceId } = args.openedDeleteTarget
    const restoreSidebarPosition = preserveDeleteSiblingPosition(args.scopeRef.current)
    const intent =
      args.threadWorktrees.length > 0
        ? ({ kind: 'threads', targets: threadDeleteTargets(args.threadWorktrees) } as const)
        : createWorktreeContextMenuDeleteIntent({
            worktree,
            batchDeleteWorktrees: args.batchDeleteWorktrees,
            isMultiContext: args.isMultiContext,
            ...(folderWorkspaceId ? { folderWorkspaceId } : {})
          })
    deferWorktreeContextMenuDeleteIntent(intent, restoreSidebarPosition)
    args.setMenuOpenState(false)
  }, [args])
  const handleOpenParent = useCallback(() => {
    if (args.validParent) {
      // A parent on another machine shares no host with the child; open the parent's own row.
      activateAndRevealWorktree(args.validParent.id, {
        navigationIntent: 'user-open',
        executionHostId: args.validParent.hostId
      })
    }
  }, [args.validParent])
  return {
    canCreateChildWorktree: canCreateChildWorktree({
      ...args,
      repo: resolveChildWorktreeRepository(args.getState().repos, args.worktree)
    }),
    copyableBranchName,
    handleAssignWorkspaceStatus,
    handleSleep,
    handleCopyBranchName,
    handleCopyName,
    handleCopyRenameError,
    handleCopyPath,
    handleCreateGroupDialogOpenChange,
    handleCreateGroupFromRepo,
    handleDelete,
    handleMoveProjectToGroup,
    handleNewChildWorktree,
    handleOpenParent,
    handleRemoveProjectFromGroup,
    handleEditDetails,
    handleSleepSubtree,
    handleSleepSubtreeWithVm,
    handleSubmitNewProjectGroup,
    handleTogglePin,
    handleToggleRead
  }
}
