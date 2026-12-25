import React from 'react'
import { ArrowRight, FolderKanban, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SendToBotMenuItem, TaskStartSplit } from '@/components/bots/send-to-bot/TaskStartSplit'
import { githubSendTarget } from '@/components/bots/send-to-bot/send-task-to-bot-open'
import { useBotsEnabled, useHasReachableBot } from '@/lib/bot-catalog'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import type { TaskPageGitHubCloseAction } from '@/components/task-page/github/issue-status/task-page-github-status-actions'
import type { RepoLabelsMetadataView } from '@/lib/work-items/github/useGitHubRepoMetadata'
import { useTranslate } from '@/i18n/use-translate'
import { GHEditSectionStatusPopover } from './gh-edit-section-status-popover'
import { GHEditSectionAssigneesPill } from './gh-edit-section-assignees'
import { GHEditSectionLabelsPill } from './gh-edit-section-labels'

export function GHEditSectionHorizontal({
  item,
  localState,
  localLabels,
  localAssignees,
  repoLabels,
  repoAssignees,
  repositoryLabelsUrl,
  attachedWorkspaceLabel,
  hasAttachedWorkspace,
  isStatePending,
  isAssigneesPending,
  isLabelsPending,
  statusPopoverOpen,
  assigneePopoverOpen,
  labelPopoverOpen,
  duplicatePickerOpen,
  duplicateSearch,
  duplicateError,
  duplicatePickerTitle,
  filteredDuplicateCandidates,
  directDuplicateTarget,
  onStatusOpenChange,
  onAssigneeOpenChange,
  onLabelOpenChange,
  onStateChange,
  onDuplicateSearchChange,
  onDuplicateSearchSubmit,
  onCloseAsDuplicate,
  onBackFromDuplicate,
  onOpenDuplicatePicker,
  onAssigneeToggle,
  onLabelToggle,
  onOpenOrUseWorkspace,
  onUse
}: {
  item: GitHubWorkItem
  localState: GitHubWorkItem['state']
  localLabels: string[]
  localAssignees: string[]
  repoLabels: RepoLabelsMetadataView
  repoAssignees: { data: GitHubAssignableUser[]; loading: boolean; error: string | null }
  repositoryLabelsUrl: string | null
  attachedWorkspaceLabel?: string | null
  hasAttachedWorkspace: boolean
  isStatePending: boolean
  isAssigneesPending: boolean
  isLabelsPending: boolean
  statusPopoverOpen: boolean
  assigneePopoverOpen: boolean
  labelPopoverOpen: boolean
  duplicatePickerOpen: boolean
  duplicateSearch: string
  duplicateError: string | null
  duplicatePickerTitle: string
  filteredDuplicateCandidates: GitHubWorkItem[]
  directDuplicateTarget: number | null
  onStatusOpenChange: (open: boolean) => void
  onAssigneeOpenChange: (open: boolean) => void
  onLabelOpenChange: (open: boolean) => void
  onStateChange: (newState: 'open' | 'closed', closeAction?: TaskPageGitHubCloseAction) => void
  onDuplicateSearchChange: (value: string) => void
  onDuplicateSearchSubmit: () => void
  onCloseAsDuplicate: (targetIssueNumber: number | string) => void
  onBackFromDuplicate: () => void
  onOpenDuplicatePicker: () => void
  onAssigneeToggle: (login: string) => void
  onLabelToggle: (label: string) => void
  onOpenOrUseWorkspace: () => void
  onUse: (item: GitHubWorkItem) => void
}): React.JSX.Element {
  const t = useTranslate()
  const hasReachableBot = useHasReachableBot(useBotsEnabled())
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/60 px-4 py-2.5">
      <GHEditSectionStatusPopover
        item={item}
        variant="pill"
        localState={localState}
        isPending={isStatePending}
        statusPopoverOpen={statusPopoverOpen}
        duplicatePickerOpen={duplicatePickerOpen}
        duplicateSearch={duplicateSearch}
        duplicateError={duplicateError}
        duplicatePickerTitle={duplicatePickerTitle}
        filteredDuplicateCandidates={filteredDuplicateCandidates}
        directDuplicateTarget={directDuplicateTarget}
        onOpenChange={onStatusOpenChange}
        onStateChange={onStateChange}
        onDuplicateSearchChange={onDuplicateSearchChange}
        onDuplicateSearchSubmit={onDuplicateSearchSubmit}
        onCloseAsDuplicate={onCloseAsDuplicate}
        onBackFromDuplicate={onBackFromDuplicate}
        onOpenDuplicatePicker={onOpenDuplicatePicker}
      />
      <GHEditSectionLabelsPill
        localLabels={localLabels}
        labelColors={item.labelColors}
        repoLabels={repoLabels}
        repositoryLabelsUrl={repositoryLabelsUrl}
        isPending={isLabelsPending}
        popoverOpen={labelPopoverOpen}
        onPopoverOpenChange={onLabelOpenChange}
        onToggle={onLabelToggle}
      />
      <GHEditSectionAssigneesPill
        localAssignees={localAssignees}
        repoAssignees={repoAssignees}
        isPending={isAssigneesPending}
        popoverOpen={assigneePopoverOpen}
        onPopoverOpenChange={onAssigneeOpenChange}
        onToggle={onAssigneeToggle}
      />
      <div className="ml-auto flex min-w-0 items-center gap-2">
        {attachedWorkspaceLabel ? (
          <span className="inline-flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
            <FolderKanban className="size-3 shrink-0" />
            <span className="truncate">{attachedWorkspaceLabel}</span>
          </span>
        ) : null}
        <TaskStartSplit
          size="icon-sm"
          menuLabel={t(
            'auto.components.GitHubItemDialog.fe6ff12dc2',
            'More issue workspace actions'
          )}
          menu={
            hasAttachedWorkspace || hasReachableBot ? (
              <>
                {hasReachableBot ? (
                  <SendToBotMenuItem target={githubSendTarget(item, 'detail')} />
                ) : null}
                {hasAttachedWorkspace ? (
                  <DropdownMenuItem onSelect={() => onUse(item)}>
                    <Plus className="size-4" />
                    {t('auto.components.GitHubItemDialog.36182aa57f', 'Start new workspace')}
                  </DropdownMenuItem>
                ) : null}
              </>
            ) : null
          }
        >
          {hasAttachedWorkspace ? (
            <Button
              type="button"
              size="sm"
              onClick={onOpenOrUseWorkspace}
              className="gap-2"
              aria-label={t(
                'auto.components.GitHubItemDialog.84855fedd0',
                'Open workspace attached to issue'
              )}
            >
              {t('auto.components.GitHubItemDialog.726db41722', 'Open workspace')}
              <ArrowRight className="size-4" />
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              onClick={() => onUse(item)}
              className="gap-2"
              aria-label={t('auto.components.GitHubItemDialog.0ab4664a8b', 'Start workspace')}
            >
              {t('auto.components.GitHubItemDialog.0ab4664a8b', 'Start workspace')}
              <ArrowRight className="size-4" />
            </Button>
          )}
        </TaskStartSplit>
      </div>
    </div>
  )
}
