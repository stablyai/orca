import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  commitTaskFolderMember,
  pushTaskFolderMember,
  taskFolderSourceControlTarget,
  type TaskFolderSourceControlRoute
} from '@/runtime/source-control/git/runtime-task-folder-client'
import { useTaskFolderStatus } from './use-task-folder-status'

const MemberReview = createContext<{
  memberRootPath: string
  commit: (message: string) => Promise<{ success: true }>
  push: (options: Parameters<typeof pushTaskFolderMember>[3]) => Promise<void>
} | null>(null)

export const useTaskFolderMemberReview = () => useContext(MemberReview)

export function TaskFolderMemberReview({
  task,
  hostId,
  member,
  children
}: {
  task: Worktree
  hostId: ExecutionHostId
  member: TaskFolderMemberCheckout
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
      push: refuseUnverifiedWrite
    }),
    [member.checkoutPath]
  )
  return route ? (
    <RoutedMemberReview route={route} task={task} member={member}>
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
  children
}: {
  route: TaskFolderSourceControlRoute
  task: Worktree
  member: TaskFolderMemberCheckout
  children: ReactNode
}) {
  const members = useMemo(() => [member], [member])
  const { snapshot, stale, failure, loadStatus } = useTaskFolderStatus(
    route,
    task.taskFolderRoot ?? task.path,
    members
  )
  const reviewed = snapshot?.repositories.find((repo) => repo.rootPath === member.checkoutPath)
  const expected = !failure && !stale && !reviewed?.error ? reviewed?.statusToken : undefined
  const proof = useRef({ snapshot, token: expected })
  useLayoutEffect(() => {
    if (proof.current.snapshot !== snapshot) {
      proof.current = { snapshot, token: expected }
    }
  }, [snapshot, expected])
  const value = useMemo(
    () => ({
      memberRootPath: member.checkoutPath,
      commit: async (message) => {
        const result = await commitTaskFolderMember(route, {
          memberRootPath: member.checkoutPath,
          message,
          expectedStatus: failure || stale ? undefined : proof.current.token,
          stageAllIfIndexEmpty: false
        })
        proof.current.token = result.statusToken
        loadStatus()
        return { success: true as const }
      },
      push: async (options) => {
        await pushTaskFolderMember(
          route,
          member.checkoutPath,
          failure || stale ? undefined : proof.current.token,
          options
        )
        loadStatus()
      }
    }),
    [member.checkoutPath, route, failure, stale, loadStatus]
  )
  return <MemberReview.Provider value={value}>{children}</MemberReview.Provider>
}
