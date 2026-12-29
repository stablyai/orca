import type { TaskPageGroups } from '../../task-page-groups'
import { RailPageSortHeader } from '@/components/rail-page/RailPageSortHeader'
import {
  nextLinearColumnOrder,
  linearColumnSort,
  type LinearOrderColumn
} from '#shared/linear/issue-view-resume-state'
import { cn } from '@/lib/class-names'
import { LIST_TABLE_SPAN_TRACKS_CLASS } from '@/lib/list-interaction/list-table-layout'
import { RailPageScroll } from '@/components/rail-page/RailPage'
import { useTranslate } from '@/i18n/use-translate'
import {
  resolveLinearIssueEmptyKind,
  shouldOfferLinearIssueFetchMore
} from './task-page-linear-issue-empty-state'
import { Button } from '@/components/ui/button'
import { isIntegrationCredentialDecryptionError } from '../../../../../../shared/secure-storage/integration-credential-errors'
import {
  clampLinearIssueListLimit,
  LINEAR_ISSUE_LIST_MAX
} from '../../../../../../shared/linear/issue-read-limits'
import { GITHUB_TASK_HEADER_SURFACE_CLASS, LINEAR_ITEM_LIMIT } from '../../task-page-source-context'
import {
  TaskPageLinearIssueBoardColumns,
  type TaskPageLinearIssueBoardColumnsGroups
} from './IssueBoardColumns'
import { TaskPageLinearIssueTable } from './IssueTable'
import { LinearIcon } from '@/components/icons/LinearIcon'
export type TaskPageLinearIssueBoardGroups = Pick<
  TaskPageGroups,
  | 'linearIssueList'
  | 'linearFilterState'
  | 'linearView'
  | 'activeLinearList'
  | 'linearFilters'
  | 'linearListPage'
> &
  TaskPageLinearIssueBoardColumnsGroups

export function TaskPageLinearIssueBoard({
  groups
}: {
  groups: TaskPageLinearIssueBoardGroups
}): React.JSX.Element | null {
  const t = useTranslate()
  const { setLinearIssueLimit, linearIssuesHasMore, linearError } = groups.linearIssueList
  const { linearAttributeFilter } = groups.linearFilterState
  const { linearMode, linearViewMode, linearGroupBy, linearOrderBy } = groups.linearView
  const {
    activeLinearIssues,
    activeLinearIssueLoading,
    activeLinearIssueError,
    activeLinearIssueHasCollectionError,
    activeLinearIssueContextLabel
  } = groups.activeLinearList
  const { linearSearchActive } = groups.linearFilters
  const { filteredLinearIssues, handleLinearOrderChange } = groups.linearListPage
  const sort = linearColumnSort(linearOrderBy)
  const header = (field: LinearOrderColumn, label: string) => (
    <RailPageSortHeader
      field={field}
      label={label}
      sort={sort}
      onSort={(column) => handleLinearOrderChange(nextLinearColumnOrder(linearOrderBy, column))}
    />
  )
  const { effectiveLinearDisplayProperties, linearIssueGridStyle } = groups.linearPresentation
  // Why: the plain list's own read decides; host-wide status flags any broken workspace.
  const linearLoginUnreadable =
    activeLinearIssues.length === 0 &&
    !activeLinearIssueContextLabel &&
    Boolean(linearError) &&
    isIntegrationCredentialDecryptionError(linearError)
  return (
    <RailPageScroll
      className={cn(
        'min-h-0 flex-1 overflow-y-auto scrollbar-sleek',
        // Focus and keyboard selection scroll rows clear of the sticky header.
        linearViewMode === 'list' && linearGroupBy === 'none' && 'lg:scroll-pt-8'
      )}
    >
      {linearViewMode === 'list' && linearGroupBy === 'none' ? (
        // Inside the scroller so the header scrolls sideways with the rows; sticky so it stays on top.
        <div
          className={cn(
            'sticky top-0 z-30 grid h-8 items-center gap-3 border-b border-border/50 rail-page-row-gutter text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground max-lg:!hidden lg:grid-cols-[var(--linear-grid-template)] [&>span]:line-clamp-2 [&>span]:min-w-0 [&>span]:leading-3.5 [&>span]:wrap-break-word [&>span]:hyphens-auto',
            GITHUB_TASK_HEADER_SURFACE_CLASS,
            LIST_TABLE_SPAN_TRACKS_CLASS
          )}
          style={linearIssueGridStyle}
        >
          {header('identifier', t('auto.components.TaskPage.37e7ee311e', 'Key'))}
          {header('title', t('auto.components.TaskPage.b1eaa18ace', 'Issue'))}
          {effectiveLinearDisplayProperties.has('labels')
            ? header('labels', t('auto.components.TaskPage.d0ca4aa1d0', 'Labels'))
            : null}
          {effectiveLinearDisplayProperties.has('team')
            ? header('team', t('auto.components.TaskPage.a98cbe7664', 'Team'))
            : null}
          {effectiveLinearDisplayProperties.has('state')
            ? header('state', t('auto.components.TaskPage.154b0fa623', 'Status'))
            : null}
          {effectiveLinearDisplayProperties.has('assignee')
            ? header('assignee', t('auto.components.TaskPage.d2a876ca53', 'Assignee'))
            : null}
          {effectiveLinearDisplayProperties.has('updated')
            ? header('updated', t('auto.components.TaskPage.f362667d55', 'Updated'))
            : null}
          <span>{t('auto.components.TaskPage.linearWorktreesColumn', 'Workspaces')}</span>
        </div>
      ) : null}
      {filteredLinearIssues.length > 0 ? (
        <p
          role="status"
          className={cn(
            'rail-page-row-gutter py-1 text-xs text-muted-foreground',
            LIST_TABLE_SPAN_TRACKS_CLASS
          )}
        >
          {t(
            'auto.components.TaskPage.linearLoadedSort',
            'Only loaded issues are sorted. Loading more can move issues between pages.'
          )}
        </p>
      ) : null}
      {linearLoginUnreadable ? (
        <div className="m-4 flex flex-col items-center justify-center rounded-md border border-border/50 bg-muted/50 px-6 py-14 text-center shadow-sm">
          <LinearIcon className="mb-4 size-8 text-muted-foreground/60" />
          <p className="text-base font-medium text-foreground">
            {t('auto.components.TaskPage.linearLoginUnreadableTitle', 'Reconnect Linear')}
          </p>
          <p className="mt-2 text-sm text-muted-foreground">
            {t(
              'auto.components.TaskPage.linearLoginUnreadableBody',
              'Unable to read saved Linear login. Reconnect it in Settings.'
            )}
          </p>
        </div>
      ) : activeLinearIssueError ? (
        <div className="border-b border-border px-4 py-4 text-sm text-destructive">
          {activeLinearIssueError}
        </div>
      ) : null}

      {activeLinearIssueLoading && activeLinearIssues.length === 0 && !linearLoginUnreadable ? (
        <div className="divide-y divide-border/50">
          {Array.from({
            length: 12
          }).map((_, i) => (
            <div key={i} className="rail-page-row-gutter py-3">
              <div className="h-4 w-4/5 animate-pulse rounded bg-muted/70" />
              <div className="mt-2 h-3 w-3/5 animate-pulse rounded bg-muted/60" />
            </div>
          ))}
        </div>
      ) : null}

      {!activeLinearIssueLoading &&
      activeLinearIssues.length === 0 &&
      !activeLinearIssueError &&
      activeLinearIssueHasCollectionError ? (
        <div className="px-4 py-10 text-center">
          <p className="text-sm font-medium text-foreground">
            {t('auto.components.TaskPage.cc8795e07c', 'Unable to load Linear issues')}
          </p>
          <p className="mt-2 text-sm text-muted-foreground">
            {t(
              'auto.components.TaskPage.5ed38a49e5',
              'Review the workspace error below, then refresh.'
            )}
          </p>
        </div>
      ) : null}

      {!activeLinearIssueLoading &&
      activeLinearIssues.length === 0 &&
      !activeLinearIssueError &&
      !activeLinearIssueHasCollectionError ? (
        <div className="px-4 py-10 text-center">
          <p className="text-sm font-medium text-foreground">
            {t('auto.components.TaskPage.903c7af49f', 'No Linear issues found')}
          </p>
          <p className="mt-2 text-sm text-muted-foreground">
            {(() => {
              if (linearMode === 'in-orca') {
                if (linearSearchActive) {
                  return t('auto.components.TaskPage.2bdefbcac3', 'Try a different search query.')
                }
                return t(
                  'auto.components.TaskPage.linearEmptyHasWorktree',
                  'No Linear tickets are linked to an Orca workspace yet. Start work from a Linear issue to see it here.'
                )
              }
              const emptyKind = resolveLinearIssueEmptyKind({
                hasContextLabel: Boolean(activeLinearIssueContextLabel),
                searchActive: linearSearchActive,
                attributeFilter: linearAttributeFilter,
                serverIssueCount: activeLinearIssues.length,
                filteredIssueCount: filteredLinearIssues.length
              })
              if (emptyKind === 'context') {
                return t(
                  'auto.components.TaskPage.25ff84769a',
                  'No issues match this Linear context.'
                )
              }
              if (emptyKind === 'search') {
                return t('auto.components.TaskPage.2bdefbcac3', 'Try a different search query.')
              }
              if (emptyKind === 'server-attribute-filter') {
                return t(
                  'auto.components.TaskPage.linearEmptyAttributeFilter',
                  'No issues match the selected filters. Clear a filter or try different criteria.'
                )
              }
              return t(
                'auto.components.TaskPage.linearEmptyUnfilteredScope',
                'No issues in this workspace scope. Try searching or adjusting teams.'
              )
            })()}
          </p>
        </div>
      ) : null}

      {!activeLinearIssueLoading &&
      activeLinearIssues.length > 0 &&
      filteredLinearIssues.length === 0 ? (
        <div className="px-4 py-10 text-center">
          <p className="text-sm font-medium text-foreground">
            {linearMode === 'in-orca' && linearSearchActive
              ? t('auto.components.TaskPage.903c7af49f', 'No Linear issues found')
              : t(
                  'auto.components.TaskPage.618107fab3',
                  'No fetched issues match the selected teams'
                )}
          </p>
          <p className="mt-2 text-sm text-muted-foreground">
            {linearMode === 'in-orca' && linearSearchActive
              ? t('auto.components.TaskPage.2bdefbcac3', 'Try a different search query.')
              : t(
                  'auto.components.TaskPage.592a55611b',
                  'Try selecting more teams or refreshing; team filters apply to the current fetched issue set.'
                )}
          </p>
          {linearMode !== 'in-orca' &&
          shouldOfferLinearIssueFetchMore({
            emptyKind: 'client-team',
            serverHasMore: linearIssuesHasMore
          }) ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3 h-7 text-xs"
              onClick={() => {
                setLinearIssueLimit((limit) =>
                  Math.min(
                    clampLinearIssueListLimit(limit + LINEAR_ITEM_LIMIT),
                    LINEAR_ISSUE_LIST_MAX
                  )
                )
              }}
            >
              {t('auto.components.TaskPage.linearFetchMore', 'Fetch more')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {linearViewMode === 'board' ? (
        <TaskPageLinearIssueBoardColumns groups={groups} />
      ) : (
        <TaskPageLinearIssueTable groups={groups} />
      )}
    </RailPageScroll>
  )
}
