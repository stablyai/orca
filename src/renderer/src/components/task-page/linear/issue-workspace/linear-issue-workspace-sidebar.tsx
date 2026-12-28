import React from 'react'
import { ChevronDown, Clipboard, FolderOpen, GitBranch } from 'lucide-react'

import { LinearIssueEditSection } from '@/components/task-page/linear/item-drawer/linear-item-drawer-edit-section'
import type { LinearEditState } from '@/components/task-page/linear/item-drawer/linear-item-drawer-types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { buildLinearIssueContextSnapshot } from '@/lib/work-items/linear/linear-issue-context-snapshot'
import { buildContainedLinkedContextBlock } from '@/lib/work-items/linked-work-item-context'
import { useTranslate } from '@/i18n/use-translate'
import { buildLinearIssueBranchName } from '@/components/task-page/linear/issue-workspace/linear-issue-workspace-text'
import type { LinearComment, LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { copyLinearIssueText } from './linear-issue-clipboard'
import { LinearIssueProjectSelector } from './linear-issue-project-selector'

function LinearIssueWorkspaceAttachmentCard({
  label,
  onOpen
}: {
  label: string | null
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="rounded-xl border border-border/60 bg-card text-card-foreground shadow-xs">
      <div className="flex h-10 items-center gap-1 border-b border-border/50 px-4 text-sm font-medium text-muted-foreground">
        <span>{t('auto.components.LinearIssueWorkspace.workspaceSection', 'Workspace')}</span>
      </div>
      <div className="p-3">
        {label ? (
          <button
            type="button"
            onClick={onOpen}
            aria-label={t(
              'auto.components.LinearIssueWorkspace.openAttachedWorkspace',
              'Open workspace attached to issue'
            )}
            className="flex min-h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground transition hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <FolderOpen className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{label}</span>
          </button>
        ) : (
          <div className="px-2 py-1.5 text-sm text-muted-foreground">
            {t('auto.components.LinearIssueWorkspace.noWorkspaceYet', 'None yet')}
          </div>
        )}
      </div>
    </section>
  )
}

function LinearIssueActionsCard({
  issue,
  comments
}: {
  issue: LinearIssue
  comments: LinearComment[]
}): React.JSX.Element {
  const t = useTranslate()
  const actionItems = [
    {
      label: t('auto.components.LinearIssueWorkspace.9a9a884236', 'Copy URL'),
      icon: Clipboard,
      action: () => void copyLinearIssueText(issue.url, 'url')
    },
    {
      label: t('auto.components.LinearIssueWorkspace.30c1242f3a', 'Copy identifier'),
      icon: Clipboard,
      action: () => void copyLinearIssueText(issue.identifier, 'identifier')
    },
    {
      label: t('auto.components.LinearIssueWorkspace.5d670ec8dc', 'Copy suggested branch name'),
      icon: GitBranch,
      action: () => void copyLinearIssueText(buildLinearIssueBranchName(issue), 'branchName')
    },
    {
      label: t('auto.components.LinearIssueWorkspace.f6c6381593', 'Copy prompt'),
      icon: Clipboard,
      action: () => {
        const renderedText = buildLinearIssueContextSnapshot(issue, comments)
        const prompt =
          buildContainedLinkedContextBlock({
            provider: 'linear',
            version: 1,
            renderedText
          }) ?? renderedText
        void copyLinearIssueText(prompt, 'prompt')
      }
    }
  ]
  return (
    <section className="rounded-xl border border-border/60 bg-card text-card-foreground shadow-xs">
      <div className="flex h-10 items-center gap-1 border-b border-border/50 px-4 text-sm font-medium text-muted-foreground">
        <span>{t('auto.components.LinearIssueWorkspace.c23e79e5c0', 'Actions')}</span>
        <ChevronDown className="size-3.5" />
      </div>
      <div className="space-y-1 p-3">
        {actionItems.map((item) => {
          const Icon = item.icon
          return (
            <Tooltip key={item.label}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={item.action}
                  className="flex min-h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground transition hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <Icon className="size-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              </TooltipTrigger>
              <TooltipContent side="left" sideOffset={6}>
                {item.label}
              </TooltipContent>
            </Tooltip>
          )
        })}
      </div>
    </section>
  )
}

export function LinearIssueWorkspaceSidebar({
  issue,
  comments,
  editState,
  attachedWorkspaceLabel,
  onOpenAttachedWorkspace,
  sourceContext
}: {
  issue: LinearIssue
  comments: LinearComment[]
  editState: LinearEditState
  attachedWorkspaceLabel: string | null
  onOpenAttachedWorkspace: () => void
  sourceContext?: TaskSourceContext | null
}): React.JSX.Element {
  return (
    <aside className="space-y-3 lg:sticky lg:top-6 lg:self-start">
      <fieldset disabled={issue.readOnly} className="min-w-0 space-y-3 disabled:opacity-60">
        <LinearIssueEditSection
          issue={issue}
          editState={editState}
          layout="properties"
          sourceContext={sourceContext}
        />
        <LinearIssueProjectSelector issue={issue} sourceContext={sourceContext} />
      </fieldset>
      <LinearIssueWorkspaceAttachmentCard
        label={attachedWorkspaceLabel}
        onOpen={onOpenAttachedWorkspace}
      />
      <LinearIssueActionsCard issue={issue} comments={comments} />
    </aside>
  )
}
