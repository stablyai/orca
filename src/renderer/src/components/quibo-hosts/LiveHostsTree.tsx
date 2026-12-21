import { useMemo } from 'react'
import type React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useWorktreeActivityStatuses } from '../sidebar/workspace-card/activity/use-worktree-activity-statuses'
import { HostsTree } from './HostsTree'
import { buildLiveHosts } from './live-hosts'

export function LiveHostsTree(): React.JSX.Element | null {
  const repos = useAppStoreKey('repos')
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const folders = useAppStoreKey('folderWorkspaces')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const removedSshTargetLabels = useAppStoreKey('removedSshTargetLabels')
  const sshConnectionStates = useAppStoreKey('sshConnectionStates')
  const workspaceIds = useMemo(
    () => [
      ...repos.flatMap((repo) => (worktreesByRepo[repo.id] ?? []).map((w) => w.id)),
      ...folders.map((folder) => folder.id)
    ],
    [repos, worktreesByRepo, folders]
  )
  const statuses = useWorktreeActivityStatuses(workspaceIds)
  const hosts = useMemo(
    () =>
      buildLiveHosts({
        repos,
        worktreesOf: (repoId) => worktreesByRepo[repoId],
        folders,
        sshTargetLabels,
        removedSshTargetLabels,
        isSshConnected: (targetId) => sshConnectionStates.get(targetId)?.status === 'connected',
        statusOf: (id) => statuses.get(id)
      }),
    [
      repos,
      worktreesByRepo,
      folders,
      sshTargetLabels,
      removedSshTargetLabels,
      sshConnectionStates,
      statuses
    ]
  )
  return <HostsTree hosts={hosts} />
}
