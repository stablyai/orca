import React, { useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { openGitGraph } from '@/lib/source-control/graph/git-graph-tab'
import { cn } from '@/lib/class-names'
import { SourceControlChangeScopeMenuContent } from './change-scope-menu'
import { listsRecentCommits, shortCommitId, type SourceControlChangeScope } from './change-scope'
import type { SourceControlPanelReadyProps } from './panel-props'
import {
  SourceControlFilterRow,
  SourceControlFilterToggle,
  useSourceControlFilterToggleFocus,
  type SourceControlFileFilterProps
} from './file-filter-controls'
import { useSourceControlScope } from './worktree-scope'

function scopeTriggerLabel(
  t: Translate,
  scope: SourceControlChangeScope,
  recentCommits: boolean
): string {
  if (scope.kind === 'commit') {
    return scope.commit.subject
  }
  return recentCommits
    ? t('auto.components.right.sidebar.SourceControl.scopeRecentCommits', 'Recent commits')
    : t('auto.components.right.sidebar.SourceControl.scopeAllCommits', 'All commits')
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
  const placementWorkspaceId = useSourceControlScope()?.placementWorkspaceId
  const { toggleRef, onCollapsed } = useSourceControlFilterToggleFocus()
  const rowRef = useRef<HTMLDivElement>(null)
  const [rowWidth, setRowWidth] = useState<number | null>(null)
  const {
    branchName,
    changeScope,
    changeScopeMenuOpen,
    compareBaseRef,
    gitHistoryContextKey,
    gitHistoryState,
    refreshGitHistory,
    resolveSplitTargetGroupId,
    setChangeScope,
    setChangeScopeMenuOpen
  } = model

  const picked = changeScope.kind === 'commit' ? changeScope.commit : null
  const scopeLabel = scopeTriggerLabel(
    t,
    changeScope,
    listsRecentCommits(compareBaseRef, branchName)
  )
  const trigger = (
    <DropdownMenuTrigger asChild>
      {/* Quiet text, not a padded Button: the label starts on the section labels' x. */}
      <button
        type="button"
        className={cn(
          '-ml-2 inline-flex h-6 min-w-0 shrink items-center gap-1 rounded-md pr-1.5 pl-2 text-xs font-medium outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-accent data-[state=open]:text-foreground',
          picked ? 'text-foreground' : 'text-muted-foreground'
        )}
        data-testid="source-control-change-scope-trigger"
      >
        <span className="min-w-0 truncate">{scopeLabel}</span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    </DropdownMenuTrigger>
  )
  return (
    <DropdownMenu
      open={changeScopeMenuOpen}
      onOpenChange={(open) => {
        if (open) {
          setRowWidth(rowRef.current?.getBoundingClientRect().width ?? null)
        }
        setChangeScopeMenuOpen(open)
      }}
    >
      <div
        ref={rowRef}
        className="flex h-[34px] shrink-0 items-center px-3"
        data-testid="source-control-change-scope"
      >
        {filter?.filterExpanded ? (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <SourceControlFilterRow {...filter} onCollapsed={onCollapsed} />
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-0.5">
            {picked ? (
              <Tooltip>
                <TooltipTrigger asChild>{trigger}</TooltipTrigger>
                {/* The full subject and hash stay available when the label truncates. */}
                <TooltipContent className="max-w-xs break-words">
                  {`${picked.subject} · ${shortCommitId(picked)}`}
                </TooltipContent>
              </Tooltip>
            ) : (
              trigger
            )}
            <div className="ml-auto flex shrink-0 items-center pl-2">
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
      {changeScopeMenuOpen ? (
        <SourceControlChangeScopeMenuContent
          scope={changeScope}
          onScopeChange={setChangeScope}
          rowWidth={rowWidth}
          historyContextKey={gitHistoryContextKey}
          historyState={gitHistoryState}
          graphSupported={graphSupported}
          onOpenGitGraph={() => {
            void openGitGraph(
              currentWorktreeId,
              () => resolveSplitTargetGroupId(),
              placementWorkspaceId
            )
          }}
          onRetry={() => void refreshGitHistory({ wakeWslDistro: true })}
        />
      ) : null}
    </DropdownMenu>
  )
}
