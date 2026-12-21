import { useMemo } from 'react'
import type React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { HostsTree } from './HostsTree'
import { buildLiveHosts } from './live-hosts'

export function LiveHostsTree(): React.JSX.Element | null {
  const repos = useAppStoreKey('repos')
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const folders = useAppStoreKey('folderWorkspaces')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const hosts = useMemo(
    () =>
      buildLiveHosts({
        repos,
        worktreesOf: (repoId) => worktreesByRepo[repoId],
        folders,
        sshTargetLabels
      }),
    [repos, worktreesByRepo, folders, sshTargetLabels]
  )
  return <HostsTree hosts={hosts} />
}
