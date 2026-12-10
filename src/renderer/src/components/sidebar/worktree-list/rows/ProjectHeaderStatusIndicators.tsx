import React from 'react'
import { RepoForkIndicator } from '@/components/repo/repo-fork-indicator'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { FolderPathStatusIndicator } from './FolderPathStatusIndicator'
import { RepoScanUnavailableIndicator } from './RepoScanUnavailableIndicator'

/** The small marks after a project header's name: fork, folder path status, repo scan status. */
export function ProjectHeaderStatusIndicators({
  repo,
  isRepoHeader,
  pathStatus
}: {
  repo: Repo | undefined
  isRepoHeader: boolean
  pathStatus: React.ComponentProps<typeof FolderPathStatusIndicator>['status']
}): React.JSX.Element {
  return (
    <>
      <RepoForkIndicator upstream={repo?.upstream} />
      <FolderPathStatusIndicator status={pathStatus} />
      {isRepoHeader && repo ? <RepoScanUnavailableIndicator repo={repo} /> : null}
    </>
  )
}
