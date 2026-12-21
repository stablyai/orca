import { useMemo } from 'react'
import type React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { HostsTree } from './HostsTree'
import { buildLiveHosts } from './live-hosts'

export function LiveHostsTree(): React.JSX.Element | null {
  const repos = useAppStoreKey('repos')
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const folderWorkspaces = useAppStoreKey('folderWorkspaces')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const hosts = useMemo(
    () => buildLiveHosts({ repos, worktreesByRepo, folderWorkspaces, sshTargetLabels }),
    [repos, worktreesByRepo, folderWorkspaces, sshTargetLabels]
  )
  return <HostsTree hosts={hosts} />
}
