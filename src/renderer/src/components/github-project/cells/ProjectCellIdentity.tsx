import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import React from 'react'
import { FileText, GitPullRequest, Lock } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { GitHubIssueType, GitHubProjectRow } from '#shared/github/projects/project-types'
import { ProjectIssueTypeCell } from './ProjectCellIssueType'
import { projectItemTypeLabel } from './project-item-type-label'

export function ProjectTitleCell({
  row,
  onOpenDialog
}: {
  row: GitHubProjectRow
  onOpenDialog?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  if (row.itemType === 'REDACTED') {
    return (
      <div className="flex items-center gap-2 text-muted-foreground">
        <Lock className="size-3.5" />
        <span className="italic">
          {t('auto.components.github.project.ProjectCell.af5d8c912a', 'Restricted item')}
        </span>
      </div>
    )
  }
  const content = (
    <div className="flex min-w-0 items-center gap-2">
      {row.itemType === 'PULL_REQUEST' ? (
        <GitPullRequest className="size-3.5 shrink-0 text-muted-foreground" />
      ) : null}
      {row.content.number != null ? (
        <span className="shrink-0 text-xs text-muted-foreground">#{row.content.number}</span>
      ) : null}
      <span className="truncate text-sm font-medium">{row.content.title}</span>
    </div>
  )
  if (row.itemType === 'DRAFT_ISSUE') {
    return <div className="flex items-center gap-2">{content}</div>
  }
  return (
    <button
      type="button"
      onClick={onOpenDialog}
      className="flex h-full w-full min-w-0 cursor-pointer items-center text-left hover:underline"
    >
      {content}
    </button>
  )
}

export function ProjectTypeCell({
  row,
  editable,
  sourceHost,
  sourceTarget,
  onEditIssueType
}: {
  row: GitHubProjectRow
  editable: boolean
  sourceHost?: string
  sourceTarget: RuntimeClientTarget
  onEditIssueType?: (issueType: GitHubIssueType | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  if (row.itemType === 'ISSUE') {
    return (
      <ProjectIssueTypeCell
        row={row}
        editable={editable}
        sourceHost={sourceHost}
        sourceTarget={sourceTarget}
        onEditIssueType={onEditIssueType}
      />
    )
  }
  const Icon =
    row.itemType === 'PULL_REQUEST'
      ? GitPullRequest
      : row.itemType === 'DRAFT_ISSUE'
        ? FileText
        : Lock
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{projectItemTypeLabel(t, row.itemType)}</span>
    </span>
  )
}
