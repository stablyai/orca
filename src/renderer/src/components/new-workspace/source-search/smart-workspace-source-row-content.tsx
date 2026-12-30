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
import { MatterIcon } from '@/components/icons/MatterIcon'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { branchRefLabel } from '../../../../../shared/git/refs/branch-ref-label'
import type { JiraSite } from '../../../../../shared/jira/jira-types'
import type {
  RowEntry,
  SmartWorkspaceNameSelection
} from '@/lib/workspace/creation/smart-workspace-name-field-model'

/** "fix(chat):" or "[Bug][Desktop]": worth keeping, but not what the eye should land on. */
const TITLE_PREFIX = /^(?:[a-z]+(?:\([^)]*\))?!?:|(?:\[[^\]]+\]\s*)+:?)\s*(?=\S)/

function RowTitle({
  row,
  title,
  startPage
}: {
  row: RowEntry
  title: string
  startPage: boolean
}): React.JSX.Element {
  if (!startPage) {
    return (
      <>
        <span className="font-medium text-foreground">{rowReference(row)?.id}</span> {title}
      </>
    )
  }
  const prefix = TITLE_PREFIX.exec(title)?.[0] ?? ''
  return (
    <>
      {prefix ? (
        <span className="text-muted-foreground @max-[26rem]/sources:hidden">{prefix}</span>
      ) : null}
      {title.slice(prefix.length)}
    </>
  )
}

function rowReference(row: RowEntry): { id: string; updatedAt: string } | null {
  if (row.kind === 'github') {
    return { id: `#${row.item.number}`, updatedAt: row.item.updatedAt }
  }
  if (row.kind === 'gitlab') {
    const prefix = row.item.type === 'mr' ? '!' : '#'
    return { id: `${prefix}${row.item.number}`, updatedAt: row.item.updatedAt }
  }
  if (row.kind === 'linear') {
    return { id: row.issue.identifier, updatedAt: row.issue.updatedAt }
  }
  if (row.kind === 'jira') {
    return { id: row.issue.key, updatedAt: row.issue.updatedAt }
  }
  return row.kind === 'matter'
    ? { id: row.issue.id, updatedAt: new Date(row.issue.updatedAt || Date.now()).toISOString() }
    : null
}

/** The number and age, in columns of their own so every title starts and scans on one edge. */
export function RowMeta({ row }: { row: RowEntry }): React.JSX.Element | null {
  const locale = useIntlLocale()
  const reference = rowReference(row)
  const at = reference ? Date.parse(reference.updatedAt) : Number.NaN
  const age = useNowSnapshot(30_000, (now) =>
    Number.isNaN(at) ? '' : formatUiShortTimeAgo(at, locale, now)
  )
  return reference ? (
    <span className="ml-auto flex shrink-0 items-center pl-4 text-xs text-muted-foreground tabular-nums">
      {reference.id}
      <span className="min-w-9 text-right">{age}</span>
    </span>
  ) : null
}

export function RowIcon({
  row,
  startPage = false
}: {
  row: RowEntry
  startPage?: boolean
}): React.JSX.Element {
  if (row.kind === 'use-name') {
    return <CaseSensitive className="size-3.5 shrink-0 text-muted-foreground" />
  }
  if (row.kind === 'create-branch') {
    return <GitBranchPlus className="size-3.5 shrink-0 text-muted-foreground" />
  }
  if (!startPage && (row.kind === 'github' || row.kind === 'gitlab')) {
    const Icon =
      row.item.type === 'pr' ? GitPullRequest : row.item.type === 'mr' ? GitMerge : CircleDot
    return <Icon className="size-3.5 shrink-0 text-muted-foreground" />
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
  if (row.kind === 'matter') {
    return <MatterIcon className="size-3.5 shrink-0 text-muted-foreground" />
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
  if (kind === 'matter') {
    return <MatterIcon className="size-3.5 shrink-0 text-muted-foreground" />
  }
  return <LinearIcon className="size-3.5 shrink-0 text-muted-foreground" />
}

export function RowLabel({
  startPage = false,
  row,
  jiraSite = null,
  showJiraSiteContext = false
}: {
  row: RowEntry
  startPage?: boolean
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
  if (row.kind === 'github' || row.kind === 'gitlab') {
    return (
      <span className="min-w-0 truncate">
        <RowTitle row={row} title={row.item.title} startPage={startPage} />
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
        <RowTitle row={row} title={row.issue.title} startPage={startPage} />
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
      <RowTitle row={row} title={row.issue.title} startPage={startPage} />
    </span>
  )
}
