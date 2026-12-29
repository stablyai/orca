import { TaskFolderMemberReview } from './task-folder-member-review'
import { worktreeGitRows } from '@/lib/workspace/ownership/worktree-git-rows'
import { resolveRepoWorktreeLaunchPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useRepoSshGate } from '@/lib/workspace/catalog/use-repo-ssh-gate'
import { Activity, useEffect, useMemo, useState, type ReactNode } from 'react'
import { TaskFolderRepoPicker } from './task-folder-repo-picker'
import { RefreshCw } from 'lucide-react'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { taskPathKey } from './use-task-folder-status'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import { BoundedMap } from '../../../../../../shared/collections/bounded-map'
import { isWorktreeRetiredByRemoval } from '../../../../../../shared/worktree/removal/removal-visibility'
import { appStoreActions } from '@/store/actions'
import {
  useAppStoreKey,
  useAppStoreEntry,
  useAppStoreFields,
  useAppStoreFieldsWhen
} from '@/store/use-app-store-keys'
import {
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from '@/store/slices/worktrees/listing/worktree-host-ownership'
import { useTranslate } from '@/i18n/use-translate'
import {
  resolveReviewRepository,
  reviewRepositoryMatchesWorkspace
} from '@/lib/source-control/review/review-owner'
import { Button } from '@/components/ui/button'
import { attachedWorktreeOwnerKey } from '../../folder-workspaces/folder-workspace-attached-worktrees'
import { selectRightSidebarPanelsShown } from '@/store/slices/right-sidebar/right-sidebar-visibility'
import { useWorktreeGitStatusObservation } from '../sync/use-worktree-git-status-observation'
import { SourceControlScopeProvider, type SourceControlScope } from './worktree-scope'

// Keeps each task's picked repo across sidebar remounts.
const selectedRepoByTask = new BoundedMap<string, string>({ maxEntries: 128 })

type TaskFolderRepoSourceControlProps = {
  activeRepo: Repo
  activeWorktree: Worktree
  members: readonly TaskFolderMemberCheckout[]
  /** The active worktree's own checkout; null when the task folder is anchored on a plain folder. */
  anchorPath: string | null
  taskKey: string
  renderFiles?: (owner: SourceControlScope) => ReactNode
  children: ReactNode
}

export function TaskFolderRepoSourceControl({
  activeRepo,
  activeWorktree,
  members: gitMembers,
  anchorPath,
  taskKey,
  renderFiles,
  children
}: TaskFolderRepoSourceControlProps): React.JSX.Element {
  const [picked, setPicked] = useState(() => selectedRepoByTask.get(taskKey) ?? null)
  const taskHost = parseExecutionHostId(activeWorktree.hostId ?? getRepoExecutionHostId(activeRepo))
  const environmentId =
    activeWorktree.runtimeOwnerEnvironmentId ??
    (taskHost?.kind === 'runtime' ? taskHost.environmentId : null)
  const hostStatus = useRuntimeHostStatusViewSelector(environmentId, (entry) => entry)
  const platform = useAppStoreFields(
    [
      'sshConnectionStates',
      'sshStateByEnvironment',
      'activeRepoId',
      'activeWorktreeId',
      'detectedWorktreesByRepo',
      'folderWorkspaces',
      'projectGroups',
      'projects',
      'repos',
      'settings',
      'worktreesByRepo'
    ],
    (state) =>
      resolveRepoWorktreeLaunchPlatform(
        state,
        new Map(environmentId && hostStatus ? [[environmentId, hostStatus]] : []),
        activeRepo,
        activeWorktree
      )
  )
  const anchorKey = anchorPath ? taskPathKey(anchorPath, platform) : null
  const gitAnchor = anchorKey
    ? gitMembers.find((member) => taskPathKey(member.checkoutPath, platform) === anchorKey)
    : undefined
  const anchor: TaskFolderMemberCheckout | undefined =
    gitAnchor ??
    (renderFiles
      ? {
          kind: 'folder',
          memberId: activeWorktree.id,
          displayName: activeRepo.displayName,
          sourcePath: activeRepo.path,
          checkoutPath: activeWorktree.path,
          relativePath: '.'
        }
      : undefined)
  const choices = anchor && !gitAnchor ? [anchor, ...gitMembers] : gitMembers
  const selected = choices.find((member) => member.checkoutPath === picked) ?? anchor ?? choices[0]

  const pick = (checkoutPath: string): void => {
    selectedRepoByTask.set(taskKey, checkoutPath)
    setPicked(checkoutPath)
  }

  const companion =
    selected === anchor ? null : (
      <TaskFolderCompanion
        key={selected.checkoutPath}
        activeRepo={activeRepo}
        activeWorktree={activeWorktree}
        selected={selected}
        platform={platform}
        renderFiles={renderFiles}
      >
        {children}
      </TaskFolderCompanion>
    )
  return (
    <div className="flex h-full min-h-0 flex-col">
      {!renderFiles || choices.length > 1 ? (
        <TaskFolderRepoPicker gitMembers={choices} selected={selected} pick={pick} />
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {renderFiles ? (
          <>
            <Activity mode={selected === anchor ? 'visible' : 'hidden'}>{children}</Activity>
            {companion}
          </>
        ) : (
          <TaskFolderMemberReview
            key={selected.checkoutPath}
            task={activeWorktree}
            isAnchor={selected === anchor}
            platform={platform}
            hostId={
              environmentId
                ? toRuntimeExecutionHostId(environmentId)
                : (activeWorktree.hostId ?? getRepoExecutionHostId(activeRepo))
            }
            member={selected}
          >
            {selected === anchor ? children : companion}
          </TaskFolderMemberReview>
        )}
      </div>
    </div>
  )
}

function TaskFolderCompanion({
  activeRepo,
  activeWorktree,
  selected,
  platform,
  renderFiles,
  children
}: Pick<
  TaskFolderRepoSourceControlProps,
  'activeRepo' | 'activeWorktree' | 'children' | 'renderFiles'
> & {
  selected: TaskFolderMemberCheckout
  platform: NodeJS.Platform | undefined
}) {
  const t = useTranslate()
  const taskHostId = activeWorktree.hostId ?? getRepoExecutionHostId(activeRepo)
  const parsedTaskHost = parseExecutionHostId(taskHostId)
  const taskRuntimeEnvId =
    activeWorktree.runtimeOwnerEnvironmentId ??
    (parsedTaskHost?.kind === 'runtime' ? parsedTaskHost.environmentId : undefined)
  const fetchHostId = taskRuntimeEnvId ? toRuntimeExecutionHostId(taskRuntimeEnvId) : taskHostId
  const repos = useAppStoreKey('repos')
  const targetRepo = useMemo(() => {
    const taskWorkspaceOwner = { hostId: taskHostId, runtimeOwnerEnvironmentId: taskRuntimeEnvId }
    const onTaskHost = (repo: Repo): boolean =>
      isGitRepoKind(repo) &&
      getRepoExecutionHostId(repo) === fetchHostId &&
      getRepoSshConnectionId(repo) === getRepoSshConnectionId(activeRepo) &&
      reviewRepositoryMatchesWorkspace(repo, taskWorkspaceOwner)
    if (selected.repoId) {
      const byId = repos.find((repo) => repo.id === selected.repoId && onTaskHost(repo))
      if (byId) {
        return byId
      }
    }
    const targetSource = taskPathKey(selected.sourcePath, platform)
    return (
      repos.find((repo) => onTaskHost(repo) && taskPathKey(repo.path, platform) === targetSource) ??
      null
    )
  }, [selected, repos, taskHostId, taskRuntimeEnvId, activeRepo, fetchHostId, platform])
  const targetRepoId = targetRepo?.id
  const visible = useAppStoreEntry('worktreesByRepo', targetRepoId ?? null)
  const detected = useAppStoreEntry(
    'detectedWorktreesByRepo',
    targetRepoId ?? null,
    (listing) => listing?.worktrees
  )
  const owner = useMemo((): SourceControlScope | null => {
    if (!targetRepo) {
      return null
    }
    const path = taskPathKey(selected.checkoutPath, platform)
    const options = worktreeHostMatchOptions({ repos }, targetRepo.id, taskHostId)
    const nestedSsh = taskRuntimeEnvId && parseExecutionHostId(taskHostId)?.kind === 'ssh'
    const matches = (row: Worktree): boolean =>
      row.repoId === targetRepo.id &&
      reviewRepositoryMatchesWorkspace(targetRepo, row) &&
      taskPathKey(row.path, platform) === path &&
      (nestedSsh
        ? row.runtimeOwnerEnvironmentId === taskRuntimeEnvId && row.hostId === taskHostId
        : worktreeMatchesHost(row, taskHostId, options))
    // Companions are usually hidden from the sidebar.
    const companionWorktree = visible?.find(matches) ?? detected?.find(matches)
    if (!companionWorktree || isWorktreeRetiredByRemoval(companionWorktree)) {
      return null
    }
    const effectiveWorktree: Worktree =
      companionWorktree.hostId ||
      companionWorktree.runtimeOwnerEnvironmentId ||
      taskHostId === LOCAL_EXECUTION_HOST_ID
        ? companionWorktree
        : {
            ...companionWorktree,
            hostId: taskHostId,
            ...(taskRuntimeEnvId ? { runtimeOwnerEnvironmentId: taskRuntimeEnvId } : {})
          }
    const repo = resolveReviewRepository(repos, effectiveWorktree, targetRepo)
    return repo
      ? {
          worktreeId: effectiveWorktree.id,
          repoId: effectiveWorktree.repoId,
          executionHostId: effectiveWorktree.runtimeOwnerEnvironmentId
            ? toRuntimeExecutionHostId(effectiveWorktree.runtimeOwnerEnvironmentId)
            : (effectiveWorktree.hostId ?? getRepoExecutionHostId(repo)),
          worktree: effectiveWorktree,
          attachedAt: effectiveWorktree.createdAt ?? 0,
          repo,
          placementWorkspaceId: activeWorktree.id,
          presentation: 'panel'
        }
      : null
  }, [
    visible,
    detected,
    targetRepo,
    selected.checkoutPath,
    platform,
    repos,
    activeWorktree.id,
    taskHostId,
    taskRuntimeEnvId
  ])

  // Status, branch comparisons and file actions share id-only slots across hosts.
  const ambiguous = useAppStoreFieldsWhen(
    !!owner,
    ['repos', 'worktreesByRepo', 'detectedWorktreesByRepo'],
    (state) => {
      if (!owner) {
        return false
      }
      const { row, isTwin } = worktreeGitRows(state, owner.worktreeId, owner.executionHostId)
      return isTwin || !row
    },
    false
  )

  const panelVisible = useAppStoreFields(
    [
      'rightSidebarOpen',
      'rightSidebarEffectiveTab',
      'rightSidebarTab',
      'activeView',
      'activePendingCreationId',
      'pendingWorktreeCreations',
      'startPages'
    ],
    (state) =>
      selectRightSidebarPanelsShown(state) &&
      (state.rightSidebarEffectiveTab ?? state.rightSidebarTab) ===
        (renderFiles ? 'explorer' : 'source-control')
  )
  const ssh = useRepoSshGate(targetRepo ?? {})
  const targetConnected = !ssh.connectionId || ssh.status === 'connected'

  const [attempt, setAttempt] = useState(0)
  const [settled, setSettled] = useState<number | null>(null)
  const canRegister =
    !targetRepoId &&
    !getRepoSshConnectionId(activeRepo) &&
    (taskHostId === LOCAL_EXECUTION_HOST_ID || parsedTaskHost?.kind === 'runtime')
  const shouldFetch = panelVisible && targetConnected && !owner
  useEffect(() => {
    if (!shouldFetch) {
      return
    }
    let cancelled = false
    setSettled(null)
    const finish = (): void => {
      if (!cancelled) {
        setSettled(attempt)
      }
    }
    const request = canRegister
      ? appStoreActions.addRepoPath(selected.sourcePath, 'git', {
          runtimeEnvironmentId: taskRuntimeEnvId ?? null
        })
      : targetRepoId
        ? appStoreActions.fetchWorktrees(targetRepoId, {
            executionHostId: fetchHostId,
            suppressRemoteLineageRefresh: true,
            forceFresh: attempt > 0
          })
        : appStoreActions.fetchRepos({ runtimeEnvironmentId: taskRuntimeEnvId ?? null })
    void request.then(finish, finish)
    return () => {
      cancelled = true
    }
  }, [
    shouldFetch,
    targetRepoId,
    fetchHostId,
    taskRuntimeEnvId,
    attempt,
    canRegister,
    selected.sourcePath
  ])

  if (!targetConnected) {
    return (
      <div className="px-4 py-2 text-xs text-muted-foreground">
        {renderFiles
          ? t('fileExplorer.member.reconnect', 'Reconnect to browse this repository.')
          : t(
              'auto.components.rightSidebar.FolderWorkspaceSourceControl.reconnect',
              'Reconnect to see this worktree’s changes.'
            )}
      </div>
    )
  }
  if (owner && ambiguous) {
    return (
      <div className="px-4 py-2 text-xs text-muted-foreground">
        {t(
          'auto.store.worktrees.removalErrors.ambiguous',
          'Workspace identity is ambiguous across hosts. Refresh projects and try again.'
        )}
      </div>
    )
  }
  if (owner) {
    if (renderFiles) {
      return renderFiles(owner)
    }
    return (
      <CompanionRepoPanel key={attachedWorktreeOwnerKey(owner)} owner={owner} active={panelVisible}>
        {children}
      </CompanionRepoPanel>
    )
  }
  return shouldFetch && settled !== attempt ? (
    <div
      role="status"
      className="flex flex-1 items-center justify-center px-4 text-center text-xs text-muted-foreground"
    >
      {t('sourceControl.multiRepo.loadingOverview', 'Checking repositories…')}
    </div>
  ) : (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-xs text-muted-foreground">
      <span>
        {t(
          'sourceControl.multiRepo.repoNotLoaded',
          'This repository’s checkout isn’t loaded in Orca yet.'
        )}
      </span>
      {canRegister ? (
        <Button
          type="button"
          variant="secondary"
          size="xs"
          title={selected.sourcePath}
          onClick={() =>
            appStoreActions.openModal('confirm-add-project-from-folder', {
              folderPath: selected.sourcePath,
              runtimeEnvironmentId: taskRuntimeEnvId ?? null
            })
          }
        >
          {t('auto.components.sidebar.AddProjectFromFolderDialog.7d1f51678c', 'Add Project')}
        </Button>
      ) : (
        <Button
          type="button"
          variant="secondary"
          size="xs"
          onClick={() => setAttempt((count) => count + 1)}
        >
          <RefreshCw className="size-3" />
          {t('sourceControl.multiRepo.refresh', 'Refresh repositories')}
        </Button>
      )}
    </div>
  )
}

function CompanionRepoPanel({
  owner,
  active,
  children
}: {
  owner: SourceControlScope
  active: boolean
  children: ReactNode
}): React.JSX.Element {
  useWorktreeGitStatusObservation(owner, { enabled: active })
  return (
    <SourceControlScopeProvider owner={owner} active={active}>
      {children}
    </SourceControlScopeProvider>
  )
}
