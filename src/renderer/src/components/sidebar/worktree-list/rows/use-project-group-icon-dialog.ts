import { useCallback, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { RepoIcon } from '#shared/repository/appearance/repo-icon'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { translate } from '@/i18n/i18n'
import { findIndexedProjectGroupOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { appStoreActions } from '@/store/actions'

type ProjectGroupIconTarget = { groupId: string; groupName: string; hostId?: ExecutionHostId }

async function saveProjectGroupIcon(
  { groupId, hostId }: ProjectGroupIconTarget,
  icon: RepoIcon | null
): Promise<void> {
  if (await appStoreActions.updateProjectGroup(groupId, { icon }, { hostId })) {
    return
  }
  toast.error(
    translate(
      'auto.components.sidebar.WorktreeList.groupIconFailed',
      'Failed to change the group icon'
    ),
    {
      description: translate(
        'auto.components.sidebar.WorktreeList.groupIconFailedDesc',
        "Orca could not confirm the icon with the group's host. The host may be offline or need an Orca update."
      )
    }
  )
}

export function useProjectGroupIconDialog(projectGroups: readonly ProjectGroup[]) {
  const [target, setTarget] = useState<ProjectGroupIconTarget | null>(null)
  // Saves run in pick order, so a slow earlier reply cannot overwrite a later pick.
  const saves = useRef<Promise<void>>(Promise.resolve())

  const open = useCallback((groupId: string, groupName: string, hostId?: ExecutionHostId) => {
    setTarget({ groupId, groupName, hostId })
  }, [])
  const close = useCallback(() => setTarget(null), [])
  const setIcon = useCallback(
    (icon: RepoIcon | null) => {
      if (target) {
        saves.current = saves.current.then(() => saveProjectGroupIcon(target, icon))
      }
    },
    [target]
  )
  const icon = useMemo(
    () =>
      target
        ? (findIndexedProjectGroupOwner(projectGroups, target.groupId, target.hostId)?.icon ?? null)
        : null,
    [projectGroups, target]
  )

  return { target, icon, open, close, setIcon }
}
