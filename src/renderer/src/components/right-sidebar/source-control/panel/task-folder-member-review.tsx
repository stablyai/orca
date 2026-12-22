import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  commitTaskFolderMember,
  getTaskFolderStatus,
  pushTaskFolderMember,
  taskFolderSourceControlTarget,
  type TaskFolderSourceControlRoute
} from '@/runtime/source-control/git/runtime-task-folder-client'
import { useTaskFolderStatus } from './use-task-folder-status'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

const MemberReview = createContext<{
  memberRootPath: string
  onStatusChange?: () => void
  commit: (message: string) => Promise<{ success: true }>
  push: (options: Parameters<typeof pushTaskFolderMember>[3]) => Promise<void>
  refreshAndPush: (options: Parameters<typeof pushTaskFolderMember>[3]) => Promise<void>
} | null>(null)

export const useTaskFolderMemberReview = () => useContext(MemberReview)

export function TaskFolderMemberReview({
  task,
  hostId,
  member,
  isAnchor,
  platform,
  children
}: {
  task: Worktree
  hostId: ExecutionHostId
  member: TaskFolderMemberCheckout
  isAnchor: boolean
  platform: NodeJS.Platform | undefined
  children: ReactNode
}) {
  const route = useMemo(() => {
    const target = taskFolderSourceControlTarget(hostId)
    return target ? { target, worktreeId: task.id, hostId } : null
  }, [hostId, task.id])
  const unavailable = useMemo(
    () => ({
      memberRootPath: member.checkoutPath,
      commit: refuseUnverifiedWrite,
      push: refuseUnverifiedWrite,
      refreshAndPush: refuseUnverifiedWrite
    }),
    [member.checkoutPath]
  )
  return route ? (
    <RoutedMemberReview
      route={route}
      task={task}
      member={member}
      isAnchor={isAnchor}
      platform={platform}
    >
      {children}
    </RoutedMemberReview>
  ) : (
    <MemberReview.Provider value={unavailable}>{children}</MemberReview.Provider>
  )
}

async function refuseUnverifiedWrite(): Promise<never> {
  throw new Error(
    'This host cannot verify task member writes. Update the workspace host before retrying.'
  )
}

function RoutedMemberReview({
  route,
  task,
  member,
  isAnchor,
  platform,
  children
}: {
  route: TaskFolderSourceControlRoute
  task: Worktree
  member: TaskFolderMemberCheckout
  isAnchor: boolean
  platform: NodeJS.Platform | undefined
  children: ReactNode
}) {
  const t = useTranslate()
  const {
    onStatusChange,
    snapshot,
    stale,
    failure,
    loadStatus,
    refreshStatus,
    refreshing,
    invalidateStatus,
    isCurrentSnapshot
  } = useTaskFolderStatus(route, task.taskFolderRoot ?? task.path, member, isAnchor, platform)
  const reviewed = snapshot?.repositories.find((repo) => repo.rootPath === member.checkoutPath)
  const expected = !failure && !stale && !reviewed?.error ? reviewed?.statusToken : undefined
  const proof = useRef({ snapshot, token: expected })
  useLayoutEffect(() => {
    if (proof.current.snapshot !== snapshot && isCurrentSnapshot(snapshot)) {
      proof.current = { snapshot, token: expected }
    }
  }, [snapshot, expected, isCurrentSnapshot])
  const value = useMemo(
    () => ({
      memberRootPath: member.checkoutPath,
      onStatusChange: isAnchor ? onStatusChange : undefined,
      commit: (message) => {
        invalidateStatus()
        return commitTaskFolderMember(route, {
          memberRootPath: member.checkoutPath,
          message,
          expectedStatus: failure || stale ? undefined : proof.current.token,
          stageAllIfIndexEmpty: false
        })
          .then((result) => {
            invalidateStatus()
            proof.current.token = result.statusToken
            return { success: true as const }
          })
          .finally(loadStatus)
      },
      push: async (options) => {
        await pushTaskFolderMember(
          route,
          member.checkoutPath,
          failure || stale ? undefined : proof.current.token,
          options
        ).finally(loadStatus)
      },
      refreshAndPush: async (options) => {
        invalidateStatus()
        const next = await getTaskFolderStatus(
          route,
          {
            workspaceRoot: task.taskFolderRoot ?? task.path,
            members: [member],
            memberRootPath: member.checkoutPath
          },
          true
        )
        const current = next.repositories.find((repo) => repo.rootPath === member.checkoutPath)
        if (!current?.statusToken || current.error) {
          throw new Error(current?.error ?? 'Repository could not be verified. Refresh and retry.')
        }
        proof.current.token = current.statusToken
        await pushTaskFolderMember(
          route,
          member.checkoutPath,
          current.statusToken,
          options
        ).finally(loadStatus)
      }
    }),
    [
      member,
      route,
      task.taskFolderRoot,
      task.path,
      failure,
      stale,
      loadStatus,
      invalidateStatus,
      onStatusChange,
      isAnchor
    ]
  )
  const verificationError =
    failure?.kind === 'failed'
      ? failure.reason
      : failure?.kind === 'outdated-host'
        ? 'Update the workspace host to verify this repository.'
        : (reviewed?.error ??
          (snapshot && !expected && !stale ? 'Repository could not be verified.' : undefined))
  return (
    <MemberReview.Provider value={value}>
      {verificationError && (
        <div className="flex items-center gap-2 px-3 py-2 text-xs text-destructive" role="alert">
          <span>{verificationError}</span>
          <Button variant="link" size="sm" disabled={refreshing} onClick={refreshStatus}>
            {t('common.retry', 'Retry')}
          </Button>
        </div>
      )}
      {children}
    </MemberReview.Provider>
  )
}
