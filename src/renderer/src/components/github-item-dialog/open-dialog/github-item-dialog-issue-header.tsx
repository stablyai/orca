import React from 'react'
import {
  ArrowRight,
  Check,
  ChevronLeft,
  CircleDashed,
  CircleDot,
  Copy,
  ExternalLink,
  FolderKanban,
  Plus,
  RefreshCw
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SendToBotMenuItem, TaskStartSplit } from '@/components/bots/send-to-bot/TaskStartSplit'
import { githubSendTarget } from '@/components/bots/send-to-bot/send-task-to-bot-open'
import { useBotsEnabled, useHasReachableBot } from '@/lib/bot-catalog'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { parseGitHubItemRepository as parseOwnerRepoFromItemUrl } from '../../../../../shared/github/work-items/work-item-target'
import { formatRelativeTime } from '@/components/github/work-item-state-presentation'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import { WorkItemIssueSourceIndicator } from './work-item-issue-source-indicator'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export function GitHubItemDialogIssueHeader({
  workItem,
  refreshTask,
  refreshing,
  canRefreshTask,
  refreshUnsupported,
  backLabel,
  onClose,
  linkCopied,
  setLinkCopyButtonRef,
  handleCopyWorkItemLink,
  issueAttachedWorkspace,
  handleOpenOrUseIssueWorkspace,
  onUse,
  localState,
  effectiveRepoId,
  repoPath,
  issueAttachedWorkspaceLabel
}: {
  refreshTask?: () => Promise<void>
  refreshing: boolean
  canRefreshTask: boolean
  refreshUnsupported: boolean
  workItem: GitHubWorkItem
  backLabel: string
  onClose: () => void
  linkCopied: boolean
  setLinkCopyButtonRef: (node: HTMLButtonElement | null) => void
  handleCopyWorkItemLink: () => Promise<void>
  issueAttachedWorkspace: object | null
  handleOpenOrUseIssueWorkspace: (item: GitHubWorkItem) => void
  onUse: (item: GitHubWorkItem) => void
  localState: GitHubWorkItem['state']
  effectiveRepoId: string | null
  repoPath: string | null
  issueAttachedWorkspaceLabel: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const hasReachableBot = useHasReachableBot(useBotsEnabled())
  const intlLocale = useIntlLocale()
  const ownerRepo = parseOwnerRepoFromItemUrl(workItem.url)
  const issueStateBadgeTone =
    localState === 'closed' ? 'bg-rose-600 text-white' : 'bg-emerald-600 text-white'

  return (
    <>
      <div className="flex-none border-b border-border/60 bg-muted/30 px-6 py-2.5">
        <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            className="-ml-2 h-7 gap-1 px-2 text-muted-foreground hover:text-foreground"
            aria-label={backLabel}
          >
            <ChevronLeft className="size-4" />
            {backLabel}
          </Button>
          <span className="text-border">·</span>
          {ownerRepo ? (
            <>
              <span className="truncate">
                <span className="text-muted-foreground">{ownerRepo.owner}</span>
                <span className="mx-1 text-muted-foreground/60">/</span>
                <span className="font-medium text-foreground">{ownerRepo.repo}</span>
              </span>
              <span className="text-muted-foreground/60">·</span>
            </>
          ) : null}
          <span className="font-mono text-muted-foreground">#{workItem.number}</span>
          <div className="ml-auto flex items-center gap-1">
            {refreshTask ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  {/* A disabled button gets no pointer events; the span keeps its reason reachable. */}
                  <span className="inline-flex">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={!canRefreshTask || refreshing}
                      onClick={() => void refreshTask()}
                      aria-label={t('auto.components.GitHubItemDialog.refreshTask', 'Refresh task')}
                    >
                      <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} />
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={6}>
                  {refreshUnsupported
                    ? t(
                        'auto.components.GitHubItemDialog.refreshTaskUnsupported',
                        'Update Orca on this server to refresh tasks here.'
                      )
                    : t('auto.components.GitHubItemDialog.refreshTask', 'Refresh task')}
                </TooltipContent>
              </Tooltip>
            ) : null}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  ref={setLinkCopyButtonRef}
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => void handleCopyWorkItemLink()}
                  aria-label={t('auto.components.GitHubItemDialog.c43fe79ee0', 'Copy GitHub link')}
                >
                  {linkCopied ? (
                    <Check className="size-4 text-emerald-500" />
                  ) : (
                    <Copy className="size-4" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                {linkCopied
                  ? t('auto.components.GitHubItemDialog.038b3d39b1', 'Copied')
                  : t('auto.components.GitHubItemDialog.c43fe79ee0', 'Copy GitHub link')}
              </TooltipContent>
            </Tooltip>
            <span role="status" className="sr-only">
              {linkCopied && t('auto.components.GitHubItemDialog.2e77dc2053', 'GitHub link copied')}
            </span>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={(event) => openAppHttpLink(workItem.url, { event })}
                  aria-label={t('auto.components.GitHubItemDialog.3fdf777817', 'Open on GitHub')}
                >
                  <ExternalLink className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={6}>
                {t('auto.components.GitHubItemDialog.3fdf777817', 'Open on GitHub')}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      </div>

      <div className="flex-none border-b border-border/60 bg-card px-6 py-4">
        <div className="flex items-start gap-4">
          <h1 className="min-w-0 flex-1 text-[28px] font-medium leading-tight text-foreground">
            <span className="break-words">{workItem.title}</span>
            <span className="ml-2 font-light text-muted-foreground">#{workItem.number}</span>
          </h1>
          <div className="flex shrink-0 items-center gap-2">
            {/* Keep Orca’s primary workspace action prominent. */}
            <TaskStartSplit
              size="icon-sm"
              menuLabel={t(
                'auto.components.GitHubItemDialog.fe6ff12dc2',
                'More issue workspace actions'
              )}
              menu={
                issueAttachedWorkspace || hasReachableBot ? (
                  <>
                    {hasReachableBot ? (
                      <SendToBotMenuItem target={githubSendTarget(workItem, 'detail')} />
                    ) : null}
                    {issueAttachedWorkspace ? (
                      <>
                        <DropdownMenuItem onSelect={() => onUse(workItem)}>
                          <Plus className="size-4" />
                          {t('auto.components.GitHubItemDialog.36182aa57f', 'Start new workspace')}
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => openAppHttpLink(workItem.url)}>
                          <ExternalLink className="size-4" />
                          {t('auto.components.GitHubItemDialog.3fdf777817', 'Open on GitHub')}
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </>
                ) : null
              }
            >
              {issueAttachedWorkspace ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => handleOpenOrUseIssueWorkspace(workItem)}
                  className="gap-1.5 whitespace-nowrap"
                  aria-label={t(
                    'auto.components.GitHubItemDialog.84855fedd0',
                    'Open workspace attached to issue'
                  )}
                >
                  {t('auto.components.GitHubItemDialog.726db41722', 'Open workspace')}
                  <ArrowRight className="size-3.5" />
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => onUse(workItem)}
                  className="gap-1.5 whitespace-nowrap"
                  aria-label={t('auto.components.GitHubItemDialog.0ab4664a8b', 'Start workspace')}
                >
                  {t('auto.components.GitHubItemDialog.0ab4664a8b', 'Start workspace')}
                  <ArrowRight className="size-3.5" />
                </Button>
              )}
            </TaskStartSplit>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium',
              issueStateBadgeTone
            )}
          >
            {localState === 'closed' ? (
              <CircleDashed className="size-3.5" />
            ) : (
              <CircleDot className="size-3.5" />
            )}
            {localState === 'closed'
              ? t('auto.components.GitHubItemDialog.ab050dffec', 'Closed')
              : t('auto.components.GitHubItemDialog.dc1ca081a8', 'Open')}
          </span>
          <span className="flex flex-wrap items-center gap-1.5">
            <span>
              <Trans
                i18n={i18n}
                defaults={t(
                  'auto.components.GitHubItemDialog.authorOpenedThisIssue',
                  '<author/> opened this issue'
                )}
                components={{
                  author: (
                    <span className="font-semibold text-foreground">
                      {workItem.author ??
                        t('auto.components.GitHubItemDialog.773ff70035', 'unknown')}
                    </span>
                  )
                }}
              />
            </span>
            <span className="text-muted-foreground/80">
              {t(
                'auto.components.GitHubItemDialog.middotUpdatedRelativeTime',
                '· updated {{time}}',
                {
                  time: formatRelativeTime(workItem.updatedAt, intlLocale)
                }
              )}
            </span>
          </span>
          <WorkItemIssueSourceIndicator
            url={workItem.url}
            repoId={effectiveRepoId}
            repoPath={repoPath}
          />
          {issueAttachedWorkspaceLabel ? (
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <FolderKanban className="size-3.5 shrink-0" />
              <span className="truncate">{issueAttachedWorkspaceLabel}</span>
            </span>
          ) : null}
        </div>
      </div>
    </>
  )
}
