import React, { useRef } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { openGitGraph } from '@/lib/source-control/graph/git-graph-tab'
import { formatSourceControlRefLabel } from './branch-context-stats'
import { SourceControlChangeScopeMenuContent, commitMetaLine } from './change-scope-menu'
import {
  ALL_CHANGES_SCOPE,
  summarizeChangeScopeEntries,
  type ChangeScopeSummary,
  type SourceControlChangeScope
} from './change-scope'
import type { SourceControlPanelReadyProps } from './panel-props'
import {
  SourceControlFilterRow,
  SourceControlFilterToggle,
  useSourceControlFilterToggleFocus,
  type SourceControlFileFilterProps
} from './file-filter-controls'
import { useSourceControlScope } from './worktree-scope'
import {
  adjacentCommitScope,
  commitStepShortcutKey,
  commitStepShortcutLabel,
  pickedCommitInPage
} from './commit-step'

function fileCountLabel(t: Translate, count: number): string {
  return t('auto.components.right.sidebar.SourceControl.scopeFileCount', '{{count}} files', {
    count,
    defaultValue_one: '{{count}} file'
  })
}

function commitCountLabel(t: Translate, count: number): string {
  return t('auto.components.right.sidebar.SourceControl.scopeCommitCount', '{{count}} commits', {
    count,
    defaultValue_one: '{{count}} commit'
  })
}

function allScopeDetail(t: Translate, files: number, commitsAhead: number): string {
  return commitsAhead > 0
    ? `${fileCountLabel(t, files)} · ${commitCountLabel(t, commitsAhead)}`
    : fileCountLabel(t, files)
}

function uncommittedScopeDetail(t: Translate, files: number): string {
  return files > 0
    ? fileCountLabel(t, files)
    : t('auto.components.right.sidebar.SourceControl.scopeNone', 'None')
}

function scopeCountTitle(
  t: Translate,
  files: number,
  lines: { added: number; removed: number } | null,
  locale: string
): string {
  const fileLabel = fileCountLabel(t, files)
  return lines && files > 0
    ? `${fileLabel} · +${lines.added.toLocaleString(locale)} −${lines.removed.toLocaleString(locale)}`
    : fileLabel
}

function scopeTriggerLabel(t: Translate, scope: SourceControlChangeScope): string {
  if (scope.kind === 'commit') {
    return scope.commit.subject
  }
  return scope.kind === 'uncommitted'
    ? t('auto.components.right.sidebar.SourceControl.scopeUncommitted', 'Uncommitted')
    : t('auto.components.right.sidebar.SourceControl.scopeAllChanges', 'All changes')
}

export function SourceControlChangeScopeBar({
  currentWorktreeId,
  model,
  graphSupported,
  filter,
  overflowMenu
}: SourceControlPanelReadyProps & {
  graphSupported: boolean
  /** Null where a folder card's header owns the filter toggle and its row. */
  filter?: SourceControlFileFilterProps | null
  overflowMenu?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const scope = useSourceControlScope()
  const placementWorkspaceId = scope?.placementWorkspaceId
  const intlLocale = useIntlLocale()
  const scopeTriggerRef = useRef<HTMLButtonElement>(null)
  const { toggleRef, onCollapsed } = useSourceControlFilterToggleFocus()
  const {
    branchEntries,
    branchLineTotal,
    branchSummary,
    changeScope,
    changeScopeMenuOpen,
    commitScopeFiles,
    compareBaseRef,
    entries,
    gitHistoryContextKey,
    gitHistoryState,
    refreshGitHistory,
    resolveSplitTargetGroupId,
    setBaseRefDialogOpen,
    setChangeScope,
    setChangeScopeMenuOpen
  } = model

  const branchReady = branchSummary?.status === 'ready'
  // Each summary walks every row: build only what the shown scope or the open menu reads.
  const uncommitted =
    changeScopeMenuOpen || changeScope.kind === 'uncommitted'
      ? summarizeChangeScopeEntries(entries)
      : null
  let all: ChangeScopeSummary | null = null
  if (changeScopeMenuOpen || changeScope.kind === 'all') {
    const allRows = summarizeChangeScopeEntries(
      branchReady ? [...entries, ...branchEntries] : entries
    )
    // Committed + uncommitted rows overlap per path, so only the deduplicated merge-base total is a true sum.
    all = {
      files: allRows.files,
      lines: !branchReady
        ? allRows.lines
        : branchLineTotal && branchLineTotal.mergeBase === branchSummary.mergeBase
          ? { added: branchLineTotal.added, removed: branchLineTotal.removed }
          : null
    }
  }
  const commitsAhead = branchReady ? (branchSummary.commitsAhead ?? 0) : 0
  const commitFiles =
    changeScope.kind === 'commit' &&
    commitScopeFiles?.commitId === changeScope.commit.id &&
    commitScopeFiles.status === 'ready'
      ? summarizeChangeScopeEntries(commitScopeFiles.entries)
      : null
  const scoped =
    changeScope.kind === 'all'
      ? all
      : changeScope.kind === 'uncommitted'
        ? uncommitted
        : commitFiles

  const showAllLabel = t(
    'auto.components.right.sidebar.SourceControl.scopeShowAll',
    'Show all changes'
  )
  const scopeLabel = scopeTriggerLabel(t, changeScope)
  const commitMeta =
    changeScope.kind === 'commit' ? commitMetaLine(changeScope.commit, intlLocale) : null
  const countTitle = scoped ? scopeCountTitle(t, scoped.files, scoped.lines, intlLocale) : null
  const historyCommits = gitHistoryState.result?.items ?? []
  const commitPickInPage = pickedCommitInPage(changeScope, historyCommits)
  const olderScope = adjacentCommitScope(changeScope, historyCommits, 'older')
  const newerScope = adjacentCommitScope(changeScope, historyCommits, 'newer')
  const olderCommitLabel = t(
    'auto.components.right.sidebar.SourceControl.scopeOlderCommit',
    'Older commit'
  )
  const newerCommitLabel = t(
    'auto.components.right.sidebar.SourceControl.scopeNewerCommit',
    'Newer commit'
  )
  return (
    <DropdownMenu open={changeScopeMenuOpen} onOpenChange={setChangeScopeMenuOpen}>
      <div
        className="@container/change-scope flex h-[34px] shrink-0 items-center px-3"
        data-testid="source-control-change-scope"
        tabIndex={-1}
      >
        {filter?.filterExpanded ? (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <SourceControlFilterRow {...filter} onCollapsed={onCollapsed} />
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  {/* Quiet text, not a padded Button: the label sits on the 12px edge and keeps its words at 240px. */}
                  <button
                    ref={scopeTriggerRef}
                    type="button"
                    className="-ml-0.5 inline-flex h-6 min-w-0 shrink items-center rounded-md px-0.5 text-xs font-medium text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    data-testid="source-control-change-scope-trigger"
                  >
                    <span className="min-w-0 truncate">{scopeLabel}</span>
                    <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
                  </button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              {/* The full label and count details stay available when the label truncates. */}
              <TooltipContent className="max-w-xs break-words">
                {scopeLabel}
                {commitMeta ? <div>{commitMeta}</div> : null}
                {countTitle ? <div>{countTitle}</div> : null}
              </TooltipContent>
            </Tooltip>
            {commitPickInPage ? (
              <div className="flex shrink-0 items-center">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="size-5"
                      aria-label={olderCommitLabel}
                      aria-keyshortcuts={commitStepShortcutKey('older')}
                      disabled={!olderScope}
                      onClick={() => olderScope && setChangeScope(olderScope)}
                    >
                      <ChevronLeft className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {olderCommitLabel} ({commitStepShortcutLabel('older')})
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="size-5"
                      aria-label={newerCommitLabel}
                      aria-keyshortcuts={commitStepShortcutKey('newer')}
                      disabled={!newerScope}
                      onClick={() => newerScope && setChangeScope(newerScope)}
                    >
                      <ChevronRight className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {newerCommitLabel} ({commitStepShortcutLabel('newer')})
                  </TooltipContent>
                </Tooltip>
              </div>
            ) : null}
            {/* Hidden when narrow: the scope menu's All changes item does the same, and the label needs the room. */}
            {changeScope.kind !== 'all' ? (
              <span className="contents @max-[200px]/change-scope:hidden">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="-ml-1 size-5 shrink-0"
                      aria-label={showAllLabel}
                      onClick={() => {
                        scopeTriggerRef.current?.focus()
                        setChangeScope(ALL_CHANGES_SCOPE)
                      }}
                    >
                      <X className="size-3" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{showAllLabel}</TooltipContent>
                </Tooltip>
              </span>
            ) : null}
            {scoped && countTitle ? (
              <>
                <span
                  aria-hidden="true"
                  className="ml-0.5 shrink-0 text-2xs tabular-nums text-muted-foreground"
                  data-testid="source-control-change-scope-count"
                >
                  {scoped.files.toLocaleString(intlLocale)}
                </span>
                <span className="sr-only">{countTitle}</span>
              </>
            ) : null}
            {commitMeta ? <span className="sr-only">{commitMeta}</span> : null}
            <div className="ml-auto flex shrink-0 items-center">
              {filter ? (
                <SourceControlFilterToggle
                  {...filter}
                  embedded={false}
                  className="size-5"
                  ref={toggleRef}
                />
              ) : null}
              {overflowMenu}
            </div>
          </div>
        )}
      </div>
      {/* An open menu always has both summaries; the checks only narrow their types. */}
      {changeScopeMenuOpen && all && uncommitted ? (
        <SourceControlChangeScopeMenuContent
          scope={changeScope}
          onScopeChange={setChangeScope}
          baseRef={branchSummary?.baseRef ?? null}
          onChangeBaseRef={() => setBaseRefDialogOpen(true)}
          allDetail={
            branchSummary?.status === 'no-merge-base' && branchSummary.baseRef === compareBaseRef
              ? t(
                  'auto.components.right.sidebar.SourceControl.scopeNoSharedHistory',
                  'No shared history with {{ref}}',
                  { ref: formatSourceControlRefLabel(branchSummary.baseRef) }
                )
              : allScopeDetail(t, all.files, commitsAhead)
          }
          uncommittedDetail={uncommittedScopeDetail(t, uncommitted.files)}
          historyContextKey={gitHistoryContextKey}
          historyState={gitHistoryState}
          graphSupported={graphSupported}
          onOpenGitGraph={() => {
            void openGitGraph(
              currentWorktreeId,
              () => resolveSplitTargetGroupId(),
              placementWorkspaceId,
              scope?.executionHostId
            )
          }}
          onRetry={() => void refreshGitHistory({ wakeWslDistro: true })}
        />
      ) : null}
    </DropdownMenu>
  )
}
