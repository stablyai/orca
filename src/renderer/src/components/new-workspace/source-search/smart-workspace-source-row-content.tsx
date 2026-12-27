import React, { createElement } from 'react'
import {
  CaseSensitive,
  CircleCheck,
  CircleDot,
  GitBranch,
  GitBranchPlus,
  GitMerge,
  GitPullRequest
} from 'lucide-react'
import { getStateTone } from '@/components/github/review-state-presentation'
import { getWorkItemStateIcon } from '@/components/github/work-item-state-badge'
import { cn } from '@/lib/class-names'
import { getClosedIssueReason } from '../../../../../shared/github/work-items/work-item-types'
import { LinearIcon } from '@/components/icons/LinearIcon'
import { JiraIcon } from '@/components/icons/JiraIcon'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { branchRefLabel } from '../../../../../shared/git/refs/branch-ref-label'
import type { JiraSite } from '../../../../../shared/jira/jira-types'
import type {
  RowEntry,
  SmartWorkspaceNameSelection
} from '@/lib/workspace/creation/smart-workspace-name-field-model'

const ID_CLASS = 'mr-1 text-muted-foreground tabular-nums'

export function RowIcon({ row }: { row: RowEntry }): React.JSX.Element {
  if (row.kind === 'use-name') {
    return <CaseSensitive className="size-3.5 shrink-0 text-muted-foreground" />
  }
  if (row.kind === 'create-branch') {
    return <GitBranchPlus className="size-3.5 shrink-0 text-muted-foreground" />
  }
  if (row.kind === 'github') {
    const { type, state } = row.item
    const closedIssue = type === 'issue' && state === 'closed'
    return createElement(getWorkItemStateIcon(row.item) ?? CircleCheck, {
      className: cn(
        'size-3.5 shrink-0',
        getStateTone(
          closedIssue && getClosedIssueReason(row.item) === 'completed' ? 'merged' : state
        )
      )
    })
  }
  if (row.kind === 'gitlab') {
    const { type, state } = row.item
    const tone = getStateTone(state === 'opened' ? 'open' : state === 'locked' ? 'closed' : state)
    return createElement(type === 'mr' ? GitMerge : CircleDot, {
      className: cn('size-3.5 shrink-0', tone)
    })
  }
  if (row.kind === 'branch') {
    return <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
  }
  if (row.kind === 'jira' || row.kind === 'jira-account') {
    return <JiraIcon className="size-3.5 shrink-0 text-muted-foreground" />
  }
  return <LinearIcon className="size-3.5 shrink-0 text-muted-foreground" />
}

export function SelectionIcon({
  kind
}: {
  kind: SmartWorkspaceNameSelection['kind']
}): React.JSX.Element {
  if (kind === 'github-pr') {
    return <GitPullRequest className="size-3.5 shrink-0 text-muted-foreground" />
  }
  if (kind === 'gitlab-mr') {
    return <GitMerge className="size-3.5 shrink-0 text-muted-foreground" />
  }
  if (kind === 'github-issue' || kind === 'gitlab-issue') {
    return <CircleDot className="size-3.5 shrink-0 text-muted-foreground" />
  }
  if (kind === 'branch') {
    return <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
  }
  if (kind === 'jira') {
    return <JiraIcon className="size-3.5 shrink-0 text-muted-foreground" />
  }
  return <LinearIcon className="size-3.5 shrink-0 text-muted-foreground" />
}

export function RowLabel({
  row,
  jiraSite = null,
  showJiraSiteContext = false
}: {
  row: RowEntry
  jiraSite?: JiraSite | null
  showJiraSiteContext?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  if (row.kind === 'use-name') {
    return (
      <span className="min-w-0 truncate">
        <Trans
          i18n={i18n}
          defaults={t(
            'auto.components.new.workspace.SmartWorkspaceNameField.useAsWorkspaceName',
            'Use <name>"{{name}}"</name> as workspace name'
          )}
          values={{ name: row.name }}
          components={{ name: <span className="font-medium text-foreground" /> }}
        />
      </span>
    )
  }
  if (row.kind === 'create-branch') {
    return (
      <span className="min-w-0 truncate">
        <Trans
          i18n={i18n}
          defaults={t(
            'auto.components.new.workspace.SmartWorkspaceNameField.createNewBranchNamed',
            'Create new branch <name>{{name}}</name>'
          )}
          values={{ name: row.name }}
          components={{
            name: <span className="font-mono text-2xs font-medium text-foreground" />
          }}
        />
      </span>
    )
  }
  if (row.kind === 'github') {
    return (
      <span className="min-w-0 truncate">
        <span className={ID_CLASS}>#{row.item.number}</span> {row.item.title}
      </span>
    )
  }
  if (row.kind === 'gitlab') {
    const prefix = row.item.type === 'mr' ? '!' : '#'
    return (
      <span className="min-w-0 truncate">
        <span className={ID_CLASS}>
          {prefix}
          {row.item.number}
        </span>{' '}
        {row.item.title}
      </span>
    )
  }
  if (row.kind === 'branch') {
    return (
      <span className="min-w-0 truncate font-mono text-2xs">
        {row.label ?? branchRefLabel(row.refName)}
      </span>
    )
  }
  if (row.kind === 'jira') {
    const siteLabel = jiraSite
      ? `${jiraSite.displayName} — ${jiraSite.email || jiraSite.siteUrl}`
      : row.issue.siteName
    return (
      <span className="min-w-0 truncate">
        <span className={ID_CLASS}>{row.issue.key}</span> {row.issue.title}
        {showJiraSiteContext && siteLabel ? (
          <span className="text-muted-foreground"> — {siteLabel}</span>
        ) : null}
      </span>
    )
  }
  if (row.kind === 'jira-account') {
    return (
      <span className="min-w-0 truncate">
        <span className="font-medium text-foreground">{row.site.displayName}</span>
        {row.site.email ? ` — ${row.site.email}` : ''}
      </span>
    )
  }
  return (
    <span className="min-w-0 truncate">
      <span className={ID_CLASS}>{row.issue.identifier}</span> {row.issue.title}
    </span>
  )
}
