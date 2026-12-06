import React from 'react'
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  Copy,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Hash,
  LoaderCircle,
  Plus,
  X
} from 'lucide-react'

import { LinearIcon } from '@/components/icons/LinearIcon'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { LinearComment, LinearIssue } from '../../../../../../shared/linear/issue-types'
import { buildLinearIssueContextSnapshot } from '@/lib/work-items/linear/linear-issue-context-snapshot'
import { buildContainedLinkedContextBlock } from '@/lib/work-items/linked-work-item-context'
import { buildLinearIssueBranchName } from '@/components/task-page/linear/issue-workspace/linear-issue-workspace-text'
import { copyLinearIssueText } from './linear-issue-clipboard'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export type LinearIssuePosition = {
  index: number
  total: number
  onPrev?: () => void
  onNext?: () => void
}

const EMPTY_COMMENTS: LinearComment[] = []

export function LinearIssueWorkspaceHeader({
  issue,
  comments = EMPTY_COMMENTS,
  issueLoading,
  attachedWorkspace,
  variant,
  backLabel,
  issuePosition,
  onClose,
  onOpenOrUseIssue,
  onUseIssue
}: {
  issue: LinearIssue
  comments?: LinearComment[]
  issueLoading: boolean
  attachedWorkspace: boolean
  variant: 'sheet' | 'page'
  backLabel: string
  issuePosition?: LinearIssuePosition | null
  onClose: () => void
  onOpenOrUseIssue: () => void
  onUseIssue: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <header className="flex h-11 flex-none items-center justify-between gap-3 border-b border-border/60 px-4">
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {variant === 'page' ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onClose}
            className="-ml-1 shrink-0"
            aria-label={backLabel}
          >
            <ChevronLeft className="size-3.5" />
            {backLabel}
          </Button>
        ) : null}
        <LinearIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="hidden truncate font-medium text-foreground sm:inline">
          {issue.workspaceName ?? t('auto.components.LinearIssueWorkspace.65239a714b', 'Linear')}
        </span>
        <ChevronRight className="hidden size-3 shrink-0 sm:inline" />
        <span className="shrink-0 font-mono text-foreground">{issue.identifier}</span>
        {issueLoading ? <LoaderCircle className="size-3.5 shrink-0 animate-spin" /> : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {issuePosition && issuePosition.total > 1 ? (
          <div className="mr-1 hidden items-center gap-0.5 md:flex">
            <span className="px-1.5 font-mono text-2xs text-muted-foreground">
              {issuePosition.index + 1} / {issuePosition.total}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={!issuePosition.onPrev}
              onClick={issuePosition.onPrev}
              aria-label={t('auto.components.LinearIssueWorkspace.prevIssue', 'Previous issue')}
            >
              <ChevronLeft className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={!issuePosition.onNext}
              onClick={issuePosition.onNext}
              aria-label={t('auto.components.LinearIssueWorkspace.nextIssue', 'Next issue')}
            >
              <ChevronRight className="size-3.5" />
            </Button>
          </div>
        ) : null}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => void copyLinearIssueText(issue.url, 'url')}
              aria-label={t('auto.components.LinearIssueWorkspace.97c19a84f1', 'Copy Linear URL')}
            >
              <Copy className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t('auto.components.LinearIssueWorkspace.9a9a884236', 'Copy URL')}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => void copyLinearIssueText(issue.identifier, 'identifier')}
              aria-label={t('auto.components.LinearIssueWorkspace.30c1242f3a', 'Copy identifier')}
            >
              <Hash className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t('auto.components.LinearIssueWorkspace.30c1242f3a', 'Copy identifier')}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() =>
                void copyLinearIssueText(buildLinearIssueBranchName(issue), 'branchName')
              }
              aria-label={t(
                'auto.components.LinearIssueWorkspace.5d670ec8dc',
                'Copy suggested branch name'
              )}
            >
              <GitBranch className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t('auto.components.LinearIssueWorkspace.5d670ec8dc', 'Copy suggested branch name')}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={() => {
                const renderedText = buildLinearIssueContextSnapshot(issue, comments)
                const prompt =
                  buildContainedLinkedContextBlock({
                    provider: 'linear',
                    version: 1,
                    renderedText
                  }) ?? renderedText
                void copyLinearIssueText(prompt, 'prompt')
              }}
              aria-label={t('auto.components.LinearIssueWorkspace.f6c6381593', 'Copy prompt')}
            >
              <Clipboard className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t('auto.components.LinearIssueWorkspace.f6c6381593', 'Copy prompt')}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              onClick={(event) => openAppHttpLink(issue.url, { event })}
              aria-label={t('auto.components.LinearIssueWorkspace.openOnLinear', 'Open on Linear')}
            >
              <ExternalLink className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t('auto.components.LinearIssueWorkspace.openOnLinear', 'Open on Linear')}
          </TooltipContent>
        </Tooltip>
        {attachedWorkspace ? (
          <DropdownMenu modal={false}>
            <ButtonGroup>
              <Button
                type="button"
                size="sm"
                onClick={onOpenOrUseIssue}
                className="gap-1.5 whitespace-nowrap"
                aria-label={t(
                  'auto.components.LinearIssueWorkspace.openAttachedWorkspace',
                  'Open workspace attached to issue'
                )}
              >
                <FolderOpen className="size-3.5" />
                {t('auto.components.LinearIssueWorkspace.openWorkspace', 'Open workspace')}
              </Button>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="icon-sm"
                  aria-label={t(
                    'auto.components.LinearIssueWorkspace.moreWorkspaceActions',
                    'More issue workspace actions'
                  )}
                >
                  <ChevronDown className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
            </ButtonGroup>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onUseIssue}>
                <Plus className="size-4" />
                {t('auto.components.LinearIssueWorkspace.startNewWorkspace', 'Start new workspace')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <Button
            type="button"
            size="sm"
            onClick={onOpenOrUseIssue}
            className="gap-1.5 whitespace-nowrap"
            aria-label={t(
              'auto.components.LinearIssueWorkspace.30a7f56c0a',
              'Start workspace from issue'
            )}
          >
            {t('auto.components.LinearIssueWorkspace.e1e0a9bca9', 'Start workspace')}
            <ArrowRight className="size-3.5" />
          </Button>
        )}
        {variant === 'sheet' ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={onClose}
                aria-label={t(
                  'auto.components.LinearIssueWorkspace.7a4997d8bb',
                  'Close Linear issue preview'
                )}
              >
                <X className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {t('auto.components.LinearIssueWorkspace.df4c86ed12', 'Close')}
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>
    </header>
  )
}
