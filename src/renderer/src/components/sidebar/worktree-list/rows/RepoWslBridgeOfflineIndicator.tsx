import React from 'react'
import { useRepoWslBridgeOffline } from '@/components/wsl-move/OfflineWslProject'
import { WslBridgeOfflineIndicator } from '@/components/wsl-move/WslBridgeOfflineIndicator'
import type { Repo } from '../../../../../../shared/repository/repo-types'

/**
 * A repo header's offline bridge state: Move preselects this repo (a Windows drive seen through WSL
 * opens at its drive path instead), Remove removes it from Orca.
 */
export function RepoWslBridgeOfflineIndicator({
  repo,
  distro,
  drive
}: {
  repo: Repo
  distro: string
  drive: boolean
}): React.JSX.Element {
  return <WslBridgeOfflineIndicator {...useRepoWslBridgeOffline(repo, { distro, drive })} />
}
