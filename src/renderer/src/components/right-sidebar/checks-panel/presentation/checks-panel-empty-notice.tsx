import React from 'react'
import {
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  Github,
  Gitlab,
  GitPullRequest
} from 'lucide-react'
import { AzureDevOpsIcon } from '@/components/icons/AzureDevOpsIcon'
import { BitbucketIcon } from '@/components/icons/BitbucketIcon'
import { GiteaIcon } from '@/components/icons/GiteaIcon'
import type { HostedReviewCreationProvider } from '#shared/source-control/hosted-review/hosted-review-creation-providers'
import type { ChecksPanelEmptyStateKind } from '../review-state/checks-panel-review-state-model'

const PROVIDER_ICONS = {
  github: Github,
  gitlab: Gitlab,
  bitbucket: BitbucketIcon,
  'azure-devops': AzureDevOpsIcon,
  gitea: GiteaIcon
}

const KIND_ICONS = {
  no_commits: GitCommitHorizontal,
  uncommitted: FileDiff,
  default_branch: GitBranch
}

/** One message in the middle of the panel, with at most a row of buttons under it. */
export function ChecksPanelEmptyNotice({
  kind,
  provider = 'github',
  badge,
  title,
  description,
  children
}: {
  kind?: ChecksPanelEmptyStateKind
  provider?: HostedReviewCreationProvider
  badge?: React.ReactNode
  title: string
  description: React.ReactNode
  children?: React.ReactNode
}): React.JSX.Element {
  const Icon =
    kind === 'not_connected' ? PROVIDER_ICONS[provider] : kind ? KIND_ICONS[kind] : GitPullRequest
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-sleek">
      <div className="m-auto flex max-w-full flex-col items-center px-2 py-6 text-center text-sm">
        <Icon className="mb-3 size-8 stroke-[1.5] text-muted-foreground" aria-hidden="true" />
        {badge ? <div className="mb-3 max-w-full">{badge}</div> : null}
        <div className="font-semibold text-foreground">{title}</div>
        <div className="mt-1 max-w-64 space-y-1 text-balance text-muted-foreground wrap-anywhere">
          {description}
        </div>
        {children ? (
          <div className="mt-4 flex flex-wrap justify-center gap-2">{children}</div>
        ) : null}
      </div>
    </div>
  )
}
