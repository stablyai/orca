import { getGitGraphViewport, setGitGraphViewport } from './git-graph-tab-controllers'
import { useGitCommitActionsSupport } from '@/runtime/source-control/git/git-commit-actions-capability'
import {
  GitGraphCommitActionControls,
  GitGraphCommitConfirmStrip
} from './git-graph-commit-action-controls'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FileDiff, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { GitHistoryCommitContextMenu } from '@/components/right-sidebar/source-control/sync/git-history-commit-context-menu'
import { GitHistoryGraphSvg } from '@/components/right-sidebar/source-control/sync/git-history-graph-svg'
import { useGitHistoryCommitActions } from '@/components/right-sidebar/source-control/sync/use-git-history-commit-actions'
import {
  formatGitHistoryTimestamp,
  formatGitHistoryTimestampForWidth
} from '@/components/right-sidebar/source-control/sync/git-history-format'
import { GitGraphModel } from './git-graph-model'
import { GIT_GRAPH_HEADER_HEIGHT, useGitGraphViewport } from './use-git-graph-viewport'
import { useGitGraphHistory, gitGraphFilterSupported } from './use-git-graph-history'
import { GitGraphFilter } from './git-graph-filter'
import { loadMoreInView } from './git-graph-viewport-paging'
import { GitGraphDetails } from './git-graph-details'
import { GitGraphRefs, useGitGraphWorkspaces } from './git-graph-ref-menu'
import {
  GIT_GRAPH_DETAILS_MIN_WIDTH,
  GIT_GRAPH_GRAPH_CELL_PADDING_X,
  type GitGraphColumnKey
} from './git-graph-columns'
import { GitGraphDetailsResizeHandle, GitGraphHeaderRow } from './git-graph-column-resize-handle'
import { useGitGraphColumns } from './use-git-graph-columns'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { editorTabWorkspace } from '@/store/slices/editor/tabs/workspace-editor-files'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

const sameGroup = () => undefined
// About 200px of rows, so scrolling fetches before the end shows.
const PAGE_AHEAD_ROWS = 8

export function GitGraphTab({ worktreeId, tabId }: { worktreeId: string; tabId: string }) {
  const t = useTranslate()
  // A folder workspace can show a child worktree's graph; its diffs belong next to it.
  const placementWorkspaceId = useAppStore((state) =>
    editorTabWorkspace(state.unifiedTabsByWorktree, tabId)
  )
  const intlLocale = useIntlLocale()
  const history = useGitGraphHistory(worktreeId)
  const { result, scope, selectedId, revealId, controller, loading } = history
  const commitActionSupport = useGitCommitActionsSupport(
    scope?.target ?? null,
    scope?.route.executionHostId ?? undefined
  )
  const workspaces = useGitGraphWorkspaces(scope)
  const [model] = useState(() => new GitGraphModel())
  const {
    rows,
    maxWidth: maxGraphWidth,
    selected,
    revealIndex
  } = model.update(result, selectedId, revealId)

  const bodyRef = useRef<HTMLDivElement>(null)
  const getScrollOffset = useCallback(
    () => getGitGraphViewport(controller, 'scrollOffset'),
    [controller]
  )
  const saveScrollOffset = useCallback(
    (offset: number) => setGitGraphViewport(controller, 'scrollOffset', offset),
    [controller]
  )
  const {
    scroll: scrollRef,
    items: virtualRows,
    lastVisible: lastVisibleIndex,
    height: virtualHeight,
    onScroll,
    reveal: revealRow
  } = useGitGraphViewport(rows.length, getScrollOffset, saveScrollOffset)
  const layout = useGitGraphColumns({
    bodyRef,
    scrollRef,
    rows,
    virtualRows,
    maxGraphWidth
  })

  const endInView = lastVisibleIndex >= 0 && lastVisibleIndex >= rows.length - 1 - PAGE_AHEAD_ROWS
  useEffect(() => {
    // Viewport demand, not scroll events: page whenever the end of loaded rows is in view.
    if (endInView) {
      loadMoreInView(controller, result)
    }
  }, [endInView, result, loading, controller])
  useLayoutEffect(() => {
    if (revealIndex !== undefined) {
      revealRow(revealIndex)
      controller.clearReveal()
    }
  }, [revealIndex, revealRow, controller])
  // Switching to another tab unmounts this view; only closing Git Graph cancels a pending Open diff.
  const isGraphOpen = useCallback(
    () =>
      useAppStore
        .getState()
        .openFiles.some((file) => file.worktreeId === worktreeId && file.mode === 'git-graph'),
    [worktreeId]
  )
  const actions = useGitHistoryCommitActions({
    activeWorktreeId: worktreeId,
    worktreePath: scope?.worktree.path ?? null,
    activeRepoTarget: scope?.target ?? null,
    ownerConnectionId: scope?.connectionId,
    resolveSplitTargetGroupId: sameGroup,
    isSurfaceOpen: isGraphOpen,
    placementWorkspaceId
  })

  const graphSvgVisibleWidth = Math.max(
    0,
    layout.resolvedWidths.graph - GIT_GRAPH_GRAPH_CELL_PADDING_X
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <div className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border px-3">
        <GitGraphFilter
          worktreeId={worktreeId}
          executionHostId={history.controller.executionHostId}
          filter={history.filter}
          supported={gitGraphFilterSupported(result)}
          onChange={history.changeFilter}
        />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('gitGraph.refresh', 'Refresh commits')}
              onClick={() => void history.refresh()}
            >
              <RefreshCw className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t('gitGraph.refresh', 'Refresh commits')}</TooltipContent>
        </Tooltip>
      </div>
      {history.error && (
        <div className="shrink-0 px-3 py-2 text-xs text-destructive">{history.error}</div>
      )}
      <div ref={bodyRef} className="flex min-h-0 flex-1">
        <div
          ref={scrollRef}
          data-resizing={layout.resizingColumn ? 'true' : undefined}
          className={cn(
            'min-h-0 min-w-0 flex-1 overflow-auto scrollbar-sleek',
            layout.resizingColumn && 'cursor-col-resize select-none'
          )}
          style={{ scrollPaddingTop: GIT_GRAPH_HEADER_HEIGHT }}
          onScroll={onScroll}
        >
          <div className="relative" style={{ minWidth: layout.tableMinWidth }}>
            <GitGraphHeaderRow
              columns={layout.columns}
              resolvedWidths={layout.resolvedWidths}
              maxGraphWidth={maxGraphWidth}
              onDragStart={layout.beginColumnDrag}
              onDraftDelta={layout.draftColumnDelta}
              onCommitDelta={layout.commitColumnDelta}
              onCancelDrag={layout.cancelColumnDrag}
              onStep={layout.stepColumn}
              onAutoFit={layout.autoFitColumn}
              onReset={layout.resetColumn}
            />
            <div className="relative" style={{ height: virtualHeight }}>
              {virtualRows.map((virtualRow) => {
                const viewModel = rows[virtualRow.index]!
                const item = viewModel.historyItem
                const fullTimestamp = formatGitHistoryTimestamp(item.timestamp, intlLocale)
                const displayTimestamp = formatGitHistoryTimestampForWidth(
                  item.timestamp,
                  layout.resolvedWidths.date,
                  intlLocale
                )
                return (
                  <ContextMenu key={item.id}>
                    <ContextMenuTrigger asChild>
                      <div
                        className={cn(
                          'absolute left-0 top-0 grid h-6 w-full items-center px-3 text-xs hover:bg-accent',
                          selected?.id === item.id && 'bg-accent'
                        )}
                        style={{
                          transform: `translateY(${virtualRow.start}px)`,
                          gridTemplateColumns: layout.columns
                        }}
                        data-current={selected?.id === item.id}
                        onClick={() => controller.select(item.id)}
                      >
                        <div
                          data-git-graph-col={'refs' satisfies GitGraphColumnKey}
                          className="flex min-w-0 gap-1 overflow-hidden pr-2"
                        >
                          <GitGraphRefs
                            controller={controller.actions}
                            support={commitActionSupport}
                            onCheckout={(ref) => controller.actions.requestBranch(item, ref)}
                            workspaces={workspaces}
                            references={item.references ?? []}
                            onSwitch={controller.switchToWorkspace}
                            currentRefId={result?.currentRef?.id}
                          />
                        </div>
                        <div
                          data-git-graph-col={'graph' satisfies GitGraphColumnKey}
                          className="min-w-0 overflow-hidden px-2"
                        >
                          <GitHistoryGraphSvg
                            viewModel={viewModel}
                            visibleWidth={graphSvgVisibleWidth}
                          />
                        </div>
                        <button
                          data-git-graph-col={'message' satisfies GitGraphColumnKey}
                          className="min-w-0 truncate px-2 text-left"
                          title={item.message}
                          onClick={() => controller.select(item.id)}
                          onDoubleClick={() => void actions.openHistoryCommitDiff(item)}
                        >
                          {item.subject}
                        </button>
                        <span
                          data-git-graph-col={'author' satisfies GitGraphColumnKey}
                          className="truncate px-2 text-muted-foreground"
                          title={item.author}
                        >
                          {item.author}
                        </span>
                        <span
                          data-git-graph-col={'date' satisfies GitGraphColumnKey}
                          className="truncate pl-2 text-2xs text-muted-foreground"
                          title={fullTimestamp}
                        >
                          {displayTimestamp}
                        </span>
                      </div>
                    </ContextMenuTrigger>
                    <GitHistoryCommitContextMenu item={item} onAction={actions.handleCommitAction}>
                      <GitGraphCommitActionControls
                        item={item}
                        controller={controller.actions}
                        support={commitActionSupport}
                        menu
                      />
                    </GitHistoryCommitContextMenu>
                  </ContextMenu>
                )
              })}
            </div>
            {result?.hasMore && (
              <Button
                className="m-2"
                variant="ghost"
                size="sm"
                disabled={history.loading}
                onClick={() => void history.loadMore()}
              >
                {t('gitGraph.loadMore', 'Load more')}
              </Button>
            )}
            {result && !result.items.length && (
              <div className="p-4 text-xs text-muted-foreground">
                {t('gitGraph.noCommits', 'No commits yet')}
              </div>
            )}
            {layout.dividerGuideX !== null && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 z-20 w-px bg-ring/65"
                style={{ left: layout.dividerGuideX }}
              />
            )}
          </div>
        </div>
        <div
          data-git-graph-details-pane
          className="relative flex shrink-0 border-l border-border"
          style={{ width: layout.effectiveDetailsWidth }}
        >
          <GitGraphDetailsResizeHandle
            label={t('gitGraph.resizeDetailsPanel', 'Resize commit details panel')}
            width={layout.effectiveDetailsWidth}
            minWidth={GIT_GRAPH_DETAILS_MIN_WIDTH}
            maxWidth={layout.detailsMaxWidth}
            onDragStart={layout.beginDetailsDrag}
            onDraftDelta={layout.draftDetailsDelta}
            onCommitDelta={layout.commitDetailsDelta}
            onCancelDrag={layout.cancelDetailsDrag}
            onStep={layout.stepDetailsWidth}
            onReset={layout.resetDetailsWidth}
          />
          <aside className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
            <GitGraphCommitConfirmStrip controller={controller.actions} />
            {selected && (
              <GitGraphDetails
                key={selected.id}
                item={selected}
                commitActions={
                  <GitGraphCommitActionControls
                    item={selected}
                    controller={controller.actions}
                    support={commitActionSupport}
                    leading={
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => void actions.openHistoryCommitDiff(selected)}
                      >
                        <FileDiff className="size-3.5" />
                        {t('gitGraph.openDiff', 'Open diff')}
                      </Button>
                    }
                  />
                }
                actions={actions}
                onParent={(id) => void history.reveal(id)}
              />
            )}
          </aside>
        </div>
      </div>
    </div>
  )
}
