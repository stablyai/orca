import { useMemo } from 'react'
import type { TaskPageGroups } from '../task-page-groups'
import { RailPageScroll } from '@/components/rail-page/RailPage'
import { cn } from '@/lib/class-names'
import { LIST_TABLE_SPAN_TRACKS_CLASS } from '@/lib/list-interaction/list-table-layout'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { IconTaskStartSplit } from '@/components/bots/send-to-bot/IconTaskStartSplit'
import { SendToBotMenuItem } from '@/components/bots/send-to-bot/TaskStartSplit'
import { gitlabSendTarget } from '@/components/bots/send-to-bot/send-task-to-bot-open'
import { useBotsEnabled, useHasReachableBot } from '@/lib/bot-catalog'
import { ArrowRight, ExternalLink } from 'lucide-react'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { getWorkItemRepo } from '@/lib/work-items/work-item-repo-row'
import {
  buildGitLabWorkItemWorkspaceIndex,
  findGitLabWorkItemWorkspace
} from '@/lib/work-items/gitlab/gitlab-work-item-workspace-attachment'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import { folderWorkspaceToWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import {
  GITLAB_ISSUE_SEARCH_UPDATE_REQUIRED_MESSAGE,
  GITLAB_MR_INVOLVEMENT_UPDATE_REQUIRED_MESSAGE
} from '#shared/source-control/runtime/source-control-runtime-capabilities'
export function TaskPageGitLabItemList({
  groups
}: {
  groups: Pick<
    TaskPageGroups,
    'repoCatalog' | 'gitlabPage' | 'codeHostDetail' | 'gitlabList' | 'workspaceActions'
  >
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const hasReachableBot = useHasReachableBot(useBotsEnabled())
  const { gitlabEmptyState } = groups.gitlabPage
  const { openGitLabDetailPage } = groups.codeHostDetail
  const { gitlabItems, gitlabLoading, gitlabError, displayedGitLabItems, gitlabPartialFailure } =
    groups.gitlabList
  const errorText = (message: string): string =>
    message === GITLAB_ISSUE_SEARCH_UPDATE_REQUIRED_MESSAGE
      ? t('codeHost.errors.gitlab.issueSearchUpdateRequired', message)
      : message === GITLAB_MR_INVOLVEMENT_UPDATE_REQUIRED_MESSAGE
        ? t('codeHost.errors.gitlab.mrInvolvementUpdateRequired', message)
        : message
  const { repos, allWorktrees, folderWorkspaces } = groups.repoCatalog
  const { handleOpenOrUseGitLabItem } = groups.workspaceActions
  const workspaceIndex = useMemo(
    () =>
      buildGitLabWorkItemWorkspaceIndex([
        ...allWorktrees,
        ...folderWorkspaces.map(folderWorkspaceToWorktree)
      ]),
    [allWorktrees, folderWorkspaces]
  )
  return (
    <div className="flex min-h-0 max-h-full flex-col overflow-hidden bg-background">
      <RailPageScroll className="min-h-0 flex-initial overflow-y-auto scroll-pt-8 scrollbar-sleek">
        {/* Inside the scroller so the header scrolls sideways with the rows; sticky so it stays on top. */}
        <div
          className={cn(
            'sticky top-0 z-30 grid grid-cols-[80px_minmax(0,3fr)_120px_110px_50px] gap-3 border-b border-border/50 bg-background rail-page-row-gutter py-2 text-[10px] font-medium uppercase tracking-[0.16em] text-muted-foreground',
            LIST_TABLE_SPAN_TRACKS_CLASS
          )}
        >
          <span>{t('auto.components.TaskPage.eb10c32872', 'ID')}</span>
          <span>{t('auto.components.TaskPage.16cba35bee', 'Title')}</span>
          <span>{t('auto.components.TaskPage.00b7ffb952', 'Type / State')}</span>
          <span>{t('auto.components.TaskPage.f362667d55', 'Updated')}</span>
          <span />
        </div>
        {gitlabError ? (
          <div className="border-b border-border rail-page-row-gutter sticky left-0 py-4 text-sm text-destructive wrap-anywhere">
            {errorText(gitlabError)}
          </div>
        ) : null}
        {gitlabPartialFailure ? (
          <div className="border-b border-status-warning-border bg-status-warning-background rail-page-row-gutter sticky left-0 py-3 text-sm text-status-warning-text wrap-anywhere">
            {t(
              'auto.components.TaskPage.projectsFailedToLoad',
              '{{failed}} of {{count}} projects failed to load',
              {
                failed: gitlabPartialFailure.failed,
                count: gitlabPartialFailure.total,
                defaultValue_one: '{{failed}} of {{count}} project failed to load'
              }
            )}
            {gitlabPartialFailure.reason ? ` · ${errorText(gitlabPartialFailure.reason)}` : null}
          </div>
        ) : null}
        {gitlabLoading && gitlabItems.length === 0 ? (
          // Fill the viewport with shimmer rows to prevent a loading height jump.
          <div className="divide-y divide-border/50">
            {Array.from({
              length: 12
            }).map((_, i) => (
              <div
                key={i}
                className={cn(
                  'grid gap-3 rail-page-row-gutter py-2 grid-cols-[80px_minmax(0,3fr)_120px_110px_50px]',
                  LIST_TABLE_SPAN_TRACKS_CLASS
                )}
              >
                <div className="h-4 w-16 animate-pulse rounded bg-muted/70" />
                <div>
                  <div className="h-4 w-3/5 animate-pulse rounded bg-muted/70" />
                </div>
                <div className="h-3 w-20 animate-pulse rounded bg-muted/60" />
                <div className="h-3 w-20 animate-pulse rounded bg-muted/60" />
                <div />
              </div>
            ))}
          </div>
        ) : null}
        {!gitlabLoading && displayedGitLabItems.length === 0 && !gitlabError ? (
          <div className="px-4 py-12 text-center">
            <p className="text-base font-medium text-foreground">{gitlabEmptyState.title}</p>
            <p className="mt-2 text-sm text-muted-foreground">{gitlabEmptyState.description}</p>
          </div>
        ) : null}
        <div className="divide-y divide-border/50">
          {displayedGitLabItems.map((item) => (
            // Why: div role="button" not a <button> — it nests an open-in-browser button, and button-in-button is invalid HTML.
            <div
              role="button"
              tabIndex={0}
              key={`${item.repoId}:${item.repoHostId ?? ''}:${item.id}`}
              onClick={() => {
                useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
                openGitLabDetailPage(item)
              }}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) {
                  return
                }
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  useAppStore.getState().recordFeatureInteraction('gitlab-tasks')
                  openGitLabDetailPage(item)
                }
              }}
              className={cn(
                'grid cursor-pointer gap-3 rail-page-row-gutter py-2 text-left grid-cols-[80px_minmax(0,3fr)_120px_110px_50px] hover:bg-muted/50',
                LIST_TABLE_SPAN_TRACKS_CLASS
              )}
            >
              <span className="font-mono text-xs text-muted-foreground">
                {/* Why: GitLab uses !N for MRs and #N for issues — match gitlab.com so rows map to web links. */}
                {item.type === 'mr' ? '!' : '#'}
                {item.number}
              </span>
              <span className="min-w-0 truncate text-sm">{item.title}</span>
              <span className="text-xs text-muted-foreground">
                {item.type === 'mr'
                  ? t('auto.components.TaskPage.e224d76876', 'MR')
                  : t('auto.components.TaskPage.b1eaa18ace', 'Issue')}{' '}
                · {item.state}
              </span>
              <span className="text-xs text-muted-foreground">
                {item.updatedAt ? new Date(item.updatedAt).toLocaleDateString(intlLocale) : ''}
              </span>
              <div className="flex items-center justify-end gap-1">
                <IconTaskStartSplit
                  menu={
                    hasReachableBot ? (
                      <SendToBotMenuItem target={gitlabSendTarget(item, 'list')} />
                    ) : null
                  }
                >
                  <GitLabItemWorkspaceButton
                    item={item}
                    variant={hasReachableBot ? 'ghost-on-accent' : 'ghost'}
                    hasAttachedWorkspace={
                      findGitLabWorkItemWorkspace(
                        workspaceIndex,
                        item,
                        getWorkItemRepo(repos, item)
                      ) !== null
                    }
                    onOpenOrCreate={handleOpenOrUseGitLabItem}
                  />
                </IconTaskStartSplit>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    openAppHttpLink(item.url, { event: e })
                  }}
                  aria-label={t('auto.components.TaskPage.bcdc1330b2', 'Open in GitLab')}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <ExternalLink className="size-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </RailPageScroll>
    </div>
  )
}

function GitLabItemWorkspaceButton({
  item,
  variant,
  hasAttachedWorkspace,
  onOpenOrCreate
}: {
  item: GitLabWorkItem
  variant: 'ghost' | 'ghost-on-accent'
  hasAttachedWorkspace: boolean
  onOpenOrCreate: (item: GitLabWorkItem) => void
}): React.JSX.Element {
  const t = useTranslate()
  const openLabel = hasAttachedWorkspace
    ? t('auto.components.GitHubItemDialog.726db41722', 'Open workspace')
    : null
  const startLabel =
    item.type === 'mr'
      ? t('auto.components.TaskPage.startWorkspaceFromMr', 'Start workspace from MR {{number}}', {
          number: item.number
        })
      : t(
          'auto.components.TaskPage.startWorkspaceFromIssue',
          'Start workspace from issue {{number}}',
          { number: item.number }
        )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={variant}
          size="icon-xs"
          data-contextual-tour-target="tasks-start-workspace"
          onClick={(event) => {
            event.stopPropagation()
            onOpenOrCreate(item)
          }}
          aria-label={openLabel ?? startLabel}
        >
          <ArrowRight className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {openLabel ?? t('auto.components.TaskPage.9497f2787c', 'Start workspace')}
      </TooltipContent>
    </Tooltip>
  )
}
