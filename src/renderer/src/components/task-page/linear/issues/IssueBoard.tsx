import { RailPageScroll } from '@/components/rail-page/RailPage'
import type { TaskPageComposerActionsModel } from '../../use-task-page-composer-actions'
import { useTranslate } from '@/i18n/use-translate'
import {
  resolveLinearIssueEmptyKind,
  shouldOfferLinearIssueFetchMore
} from './task-page-linear-issue-empty-state'
import { Button } from '@/components/ui/button'
import { LinearIcon } from '@/components/task-page/task-page-localized-options'
import { isIntegrationCredentialDecryptionError } from '../../../../../../shared/secure-storage/integration-credential-errors'
import {
  clampLinearIssueListLimit,
  LINEAR_ISSUE_LIST_MAX
} from '../../../../../../shared/linear/issue-read-limits'
import { LINEAR_ITEM_LIMIT } from '../../task-page-source-context'
import { TaskPageLinearIssueBoardColumns } from './IssueBoardColumns'
import { TaskPageLinearIssueTable } from './IssueTable'
import type { LinearStagePreset } from './task-page-linear-issue-grouping'
export function TaskPageLinearIssueBoard({
  model,
  stagePreset = 'all',
  stageFilteredCount,
  onResetStagePreset,
  showEmptyColumns = false
}: {
  model: TaskPageComposerActionsModel
  stagePreset?: LinearStagePreset
  stageFilteredCount?: number
  onResetStagePreset?: () => void
  showEmptyColumns?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const {
    linearMode,
    setLinearIssueLimit,
    linearIssuesHasMore,
    linearAttributeFilter,
    linearViewMode,
    activeLinearIssues,
    activeLinearIssueLoading,
    activeLinearIssueError,
    linearError,
    activeLinearIssueHasCollectionError,
    activeLinearIssueContextLabel,
    linearSearchActive,
    filteredLinearIssues
  } = model
  // Why: the plain list's own read decides; host-wide status flags any broken workspace.
  const linearLoginUnreadable =
    activeLinearIssues.length === 0 &&
    !activeLinearIssueContextLabel &&
    Boolean(linearError) &&
    isIntegrationCredentialDecryptionError(linearError)
  const isBoard = linearViewMode === 'board'
  return (
    <RailPageScroll
      className={
        isBoard
          ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
          : 'min-h-0 flex-1 overflow-y-auto scrollbar-sleek'
      }
    >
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

      {!activeLinearIssueLoading &&
      filteredLinearIssues.length > 0 &&
      stagePreset !== 'all' &&
      stageFilteredCount === 0 &&
      !(linearViewMode === 'board' && showEmptyColumns) ? (
        <div className="px-4 py-12 text-center">
          <p className="text-sm font-medium text-foreground">
            {t('auto.components.TaskPage.linearEmptyStagePresetTitle', 'No issues in this view')}
          </p>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {t(
              'auto.components.TaskPage.linearEmptyStagePresetBody',
              'None of the loaded issues match this stage filter.'
            )}
          </p>
          <div className="mt-3 flex items-center justify-center gap-2">
            {onResetStagePreset ? (
              <Button type="button" variant="outline" size="xs" onClick={onResetStagePreset}>
                {t('auto.components.TaskPage.linearShowAllIssues', 'Show all issues')}
              </Button>
            ) : null}
            {linearViewMode === 'board' &&
            model.activeLinearIssueCanRequestMore &&
            model.activeLinearIssueLimit < LINEAR_ISSUE_LIST_MAX ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  model.ensureActiveLinearIssueLimit(
                    model.activeLinearIssueLimit + LINEAR_ITEM_LIMIT
                  )
                }}
              >
                {t('auto.components.TaskPage.linearLoadMoreIssues', 'Load more issues')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : linearViewMode === 'board' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {!activeLinearIssueLoading &&
          filteredLinearIssues.length > 0 &&
          stagePreset !== 'all' &&
          stageFilteredCount === 0 ? (
            <div className="flex flex-none items-center justify-between gap-2 border-b border-border/60 px-3 py-1.5 text-xs text-muted-foreground">
              <span>
                {t(
                  'auto.components.TaskPage.linearEmptyStagePresetBody',
                  'None of the loaded issues match this stage filter.'
                )}
              </span>
              {onResetStagePreset ? (
                <Button type="button" variant="outline" size="xs" onClick={onResetStagePreset}>
                  {t('auto.components.TaskPage.linearShowAllIssues', 'Show all issues')}
                </Button>
              ) : null}
            </div>
          ) : null}
          <TaskPageLinearIssueBoardColumns
            model={model}
            stagePreset={stagePreset}
            showEmptyColumns={showEmptyColumns}
          />
          {!activeLinearIssueLoading &&
          model.activeLinearIssueCanRequestMore &&
          model.activeLinearIssueLimit < LINEAR_ISSUE_LIST_MAX ? (
            <div className="flex flex-none items-center justify-center border-t border-border/60 px-3 py-1.5">
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  model.ensureActiveLinearIssueLimit(
                    model.activeLinearIssueLimit + LINEAR_ITEM_LIMIT
                  )
                }}
              >
                {t('auto.components.TaskPage.linearLoadMoreIssues', 'Load more issues')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        <TaskPageLinearIssueTable model={model} stagePreset={stagePreset} />
      )}
    </RailPageScroll>
  )
}
