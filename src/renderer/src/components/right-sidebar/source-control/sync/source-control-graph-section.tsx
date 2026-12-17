import React, { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { GitGraphModel } from '@/components/editor/git-graph/git-graph-model'
import type { GitHistoryItem } from '../../../../../../shared/git/history/git-history-types'
import type { GitHistoryItemViewModel } from '../../../../../../shared/git/history/git-history-graph'
import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { SectionHeader } from '../listing/section-header'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import {
  commitScopeFromGraphPage,
  reconcileGraphPickedCommit,
  shortCommitId,
  type SourceControlChangeScope
} from '../panel/change-scope'
import { GitHistoryGraphSvg } from './git-history-graph-svg'
import { SourceControlGraphCommitHoverCard } from './source-control-graph-commit-hover-card'
import { SourceControlGraphReferenceBadge } from './source-control-graph-reference-badge'
import { useSourceControlGraphHistory } from './use-source-control-graph-history'

const GRAPH_COLUMN_MAX_WIDTH = 66

export function SourceControlGraphSection({
  worktreeId,
  executionHostId,
  gitHistoryContextKey,
  fileListScrollElement,
  changeScope,
  onSelectCommit,
  onOpenCommitDiff,
  loadCommitFiles
}: {
  worktreeId: string
  executionHostId?: ExecutionHostId
  gitHistoryContextKey: string
  fileListScrollElement: HTMLDivElement | null
  changeScope: SourceControlChangeScope
  onSelectCommit: (scope: SourceControlChangeScope) => void
  onOpenCommitDiff: (item: GitHistoryItem) => Promise<void>
  loadCommitFiles: (item: GitHistoryItem) => Promise<GitBranchChangeEntry[]>
}): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(true)
  const graphPicked = changeScope.kind === 'commit' && changeScope.pickedFromGraphPage === true
  // 图谱提交的父节点由图谱历史负责，折叠时也保持挂载同步。
  const history = useSourceControlGraphHistory(worktreeId, expanded || graphPicked, executionHostId)
  const historyResult = history.result
  const refreshGraphHistory = history.refresh
  const [model] = useState(() => new GitGraphModel())
  const { rows, maxWidth } = model.update(history.result)
  const graphWidth = Math.max(44, Math.min(maxWidth, GRAPH_COLUMN_MAX_WIDTH))
  const appliedHistoryContextKey = useRef(gitHistoryContextKey)

  useEffect(() => {
    if (!expanded && !graphPicked) {
      return
    }
    if (appliedHistoryContextKey.current === gitHistoryContextKey) {
      return
    }
    if (!historyResult) {
      return
    }
    appliedHistoryContextKey.current = gitHistoryContextKey
    void refreshGraphHistory(false)
  }, [expanded, gitHistoryContextKey, graphPicked, historyResult, refreshGraphHistory])

  useEffect(() => {
    if (!history.result) {
      return
    }
    const next = reconcileGraphPickedCommit(changeScope, history.result)
    if (next) {
      onSelectCommit(next)
    }
  }, [changeScope, history.result, onSelectCommit])

  const toggleExpanded = (): void => {
    setExpanded((current) => !current)
  }

  const renderRow = (viewModel: GitHistoryItemViewModel): React.JSX.Element => {
    const item = viewModel.historyItem
    const selected = changeScope.kind === 'commit' && changeScope.commit.id === item.id
    const reference = item.references?.[0]
    return (
      <SourceControlGraphCommitHoverCard
        key={item.id}
        item={item}
        currentRefId={history.result?.currentRef?.id}
        loadCommitFiles={loadCommitFiles}
      >
        <button
          type="button"
          data-testid="source-control-graph-row"
          data-current={selected ? 'true' : undefined}
          className={cn(
            'flex h-6 w-full items-center gap-2 px-3 text-left text-xs transition-colors hover:bg-accent/40',
            selected && 'bg-accent hover:bg-accent'
          )}
          onClick={(event) => {
            if (event.detail > 1 || !history.result) {
              return
            }
            onSelectCommit(commitScopeFromGraphPage(item, history.result))
          }}
          onDoubleClick={() => {
            if (history.result) {
              void onOpenCommitDiff(item)
            }
          }}
        >
          <span
            className="flex h-6 shrink-0 items-center overflow-hidden"
            style={{ width: graphWidth }}
          >
            <GitHistoryGraphSvg viewModel={viewModel} visibleWidth={graphWidth} />
          </span>
          {reference ? (
            <SourceControlGraphReferenceBadge
              reference={reference}
              currentRefId={history.result?.currentRef?.id}
              compact
            />
          ) : null}
          <span className="min-w-0 flex-1 truncate text-foreground">{item.subject}</span>
          <span className="shrink-0 font-mono text-2xs text-muted-foreground">
            {shortCommitId(item)}
          </span>
        </button>
      </SourceControlGraphCommitHoverCard>
    )
  }

  return (
    <section data-testid="source-control-graph-section">
      <SectionHeader
        label={t('auto.components.right.sidebar.SourceControl.graphSection', 'Graph')}
        isCollapsed={!expanded}
        onToggle={toggleExpanded}
      />
      {expanded ? (
        <div data-testid="source-control-graph-body">
          {history.error ? (
            <div className="flex items-center gap-2 px-3 pb-1 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1 truncate" title={history.error}>
                {t(
                  'auto.components.right.sidebar.SourceControl.scopeCommitsFailed',
                  "Couldn't load commits."
                )}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => void history.refresh()}
              >
                {t('auto.components.right.sidebar.SourceControl.scopeRetryCommits', 'Retry')}
              </Button>
            </div>
          ) : null}
          {rows.length > 0 ? (
            <VirtualizedList
              rows={rows}
              scrollElement={fileListScrollElement}
              fixedRowHeight
              getRowKey={(viewModel) => viewModel.historyItem.id}
              renderRow={renderRow}
            />
          ) : null}
          {!history.result && !history.error ? (
            <div className="px-3 pb-2 text-xs text-muted-foreground">
              {history.scope
                ? t(
                    'auto.components.right.sidebar.SourceControl.scopeLoadingCommits',
                    'Loading commits…'
                  )
                : t('gitGraph.noCommits', 'No commits yet')}
            </div>
          ) : null}
          {history.result && rows.length === 0 ? (
            <div className="px-3 pb-2 text-xs text-muted-foreground">
              {t('gitGraph.noCommits', 'No commits yet')}
            </div>
          ) : null}
          {history.result?.hasMore ? (
            <div className="px-3 pb-2">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={history.loading}
                onClick={() => void history.loadMore()}
              >
                {t('gitGraph.loadMore', 'Load more')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
