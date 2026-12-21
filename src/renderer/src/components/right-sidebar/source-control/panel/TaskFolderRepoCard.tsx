import { useState } from 'react'
import { ChevronDown, ChevronRight, GitPullRequest } from 'lucide-react'
import type { MultiRepoRepositoryStatus } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import { wslNotRunningRefusalDistro } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { basename, dirname } from '@/lib/path'
import { STATUS_COLORS } from '@/lib/source-control/paths/git-path-decoration'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { TaskFolderSourceControlRoute } from '@/runtime/source-control/git/runtime-task-folder-client'
import { TaskFolderInlineDiff } from './TaskFolderInlineDiff'
import { canPublishMember } from './task-folder-review-session'

type TaskFolderRepoCardProps = {
  route: TaskFolderSourceControlRoute
  repo: MultiRepoRepositoryStatus
  showIncludeToggle: boolean
  included: boolean
  onToggleInclude: () => void
  defaultExpanded: boolean
  diffRefresh?: number
  onDiffPending?: (root: string, file: string, pending: boolean) => void
  selectionDisabled?: boolean
  stagedOnly?: boolean
  omitted?: ReadonlySet<string>
  onTogglePath?: (path: string) => void
  pushDisabled: boolean
  onPushAndPr: () => void
  /** The user's Retry of a member refused as stopped: a status read that may start its distro. */
  onRetryStopped?: () => void
}

function statusDecorationColor(statusChar: string): string {
  if (statusChar === 'U') {
    return STATUS_COLORS.untracked
  }
  if (statusChar.includes('A')) {
    return STATUS_COLORS.added
  }
  if (statusChar.includes('D')) {
    return STATUS_COLORS.deleted
  }
  if (statusChar.includes('R')) {
    return STATUS_COLORS.renamed
  }
  return STATUS_COLORS.modified
}

export function TaskFolderRepoCard({
  route,
  repo,
  showIncludeToggle,
  included,
  onToggleInclude,
  defaultExpanded,
  diffRefresh,
  onDiffPending,
  selectionDisabled,
  stagedOnly,
  omitted,
  onTogglePath,
  pushDisabled,
  onPushAndPr,
  onRetryStopped
}: TaskFolderRepoCardProps): React.JSX.Element | null {
  const t = useTranslate()
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null)
  const [openFilePath, setOpenFilePath] = useState<string | null>(null)
  // The diff mount a click or Refresh opened; a status change remounts it under another key.
  const [userDiffKey, setUserDiffKey] = useState<string | null>(null)
  const diffMountKey = (path: string) => JSON.stringify([path, repo.statusToken, diffRefresh])
  const [seenDiffRefresh, setSeenDiffRefresh] = useState(diffRefresh)
  const isExpanded = expandedOverride ?? defaultExpanded
  // Older hosts omit the status token that normally changes when a file disappears.
  const openDiffKey =
    openFilePath !== null &&
    isExpanded &&
    !repo.error &&
    (repo.statusToken || repo.changes.some((change) => change.path === openFilePath))
      ? diffMountKey(openFilePath)
      : null
  if (openFilePath !== null && diffRefresh !== seenDiffRefresh) {
    setSeenDiffRefresh(diffRefresh)
    setUserDiffKey(openDiffKey)
    // React retries this render immediately. Skip building rows it would discard.
    return null
  } else if (userDiffKey !== null && userDiffKey !== openDiffKey) {
    // The act ends with its mount: a status hash that later comes back must not count as it.
    setUserDiffKey(null)
    return null
  }
  const branch =
    repo.branch ?? (!repo.error ? t('sourceControl.multiRepo.detachedHead', 'Detached HEAD') : null)
  return (
    <section>
      <div className="group/repo flex items-center gap-1.5 bg-muted/20 px-3 py-1.5 hover:bg-accent/40">
        {showIncludeToggle ? (
          <Checkbox
            size="sm"
            disabled={selectionDisabled}
            checked={included}
            onCheckedChange={() => onToggleInclude()}
            aria-label={t('sourceControl.multiRepo.includeRepo', 'Include {{name}} in batch', {
              name: repo.displayName
            })}
          />
        ) : null}
        <button
          type="button"
          aria-expanded={isExpanded}
          title={[repo.rootPath, branch].filter(Boolean).join(' · ')}
          onClick={() => setExpandedOverride(!isExpanded)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          {isExpanded ? (
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="flex min-w-0 flex-1 flex-col @min-[260px]:flex-row @min-[260px]:items-center @min-[260px]:gap-1.5">
            <span className="truncate text-xs font-semibold text-foreground">
              {repo.displayName}
            </span>
            {branch ? (
              <span
                title={branch}
                className="flex min-w-0 items-center gap-1 text-2xs text-muted-foreground @min-[260px]:max-w-1/2"
              >
                <span aria-hidden className="hidden @min-[260px]:inline">
                  ·
                </span>
                <span className="truncate">{branch}</span>
              </span>
            ) : null}
          </span>
        </button>

        {showIncludeToggle && !included ? (
          <span className="shrink-0 text-2xs text-muted-foreground">
            {t('sourceControl.multiRepo.excluded', 'Excluded')}
          </span>
        ) : null}

        {showIncludeToggle && canPublishMember(repo) && (
          <span className="opacity-0 transition-opacity group-hover/repo:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  // aria-disabled keeps keyboard focus (and focus-within visibility) when an action starts.
                  aria-disabled={pushDisabled}
                  className="aria-disabled:cursor-not-allowed"
                  onClick={pushDisabled ? undefined : onPushAndPr}
                  aria-label={t('sourceControl.multiRepo.pushPr', 'Push & PR')}
                >
                  <GitPullRequest className="size-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="left">
                {t('sourceControl.multiRepo.pushPr', 'Push & PR')}
              </TooltipContent>
            </Tooltip>
          </span>
        )}

        <span className="min-w-4 shrink-0 rounded bg-muted px-1 text-center text-2xs font-medium tabular-nums text-muted-foreground">
          {repo.changes.length}
        </span>
      </div>

      {isExpanded && repo.error ? (
        <div className="mx-3 my-2 space-y-1">
          <p className="select-text border-l-2 border-status-warning-border pl-2 text-xs leading-relaxed text-muted-foreground wrap-anywhere">
            {repo.error}
          </p>
          {onRetryStopped && wslNotRunningRefusalDistro(repo.error) !== null ? (
            <Button variant="outline" size="xs-tight" onClick={onRetryStopped}>
              {t('common.retry', 'Retry')}
            </Button>
          ) : null}
        </div>
      ) : isExpanded ? (
        <div className="py-1">
          {repo.changes.length === 0 ? (
            <p className="px-3 py-1 text-2xs text-muted-foreground">
              {t('sourceControl.multiRepo.clean', 'Working tree clean')}
            </p>
          ) : (
            <ul>
              {repo.changes.map((change) => {
                const isDiffOpen = openFilePath === change.path
                const statusChar = change.untracked
                  ? 'U'
                  : change.staged && change.unstaged
                    ? `${change.indexStatus}${change.worktreeStatus}`
                    : change.staged
                      ? change.indexStatus
                      : change.worktreeStatus
                const fileName = basename(change.path)
                const parentDir = dirname(change.path)
                const dirHint = parentDir === '.' ? '' : parentDir
                return (
                  <li key={change.path}>
                    <div
                      className={cn(
                        'flex items-center gap-2 pl-7 pr-3 hover:bg-accent/60',
                        isDiffOpen && 'bg-accent/50'
                      )}
                    >
                      {onTogglePath ? (
                        <Checkbox
                          size="sm"
                          aria-label={t(
                            'sourceControl.multiRepo.includeFile',
                            'Include {{path}} in commit',
                            { path: change.path }
                          )}
                          checked={
                            included && (stagedOnly ? change.staged : !omitted?.has(change.path))
                          }
                          disabled={!included || stagedOnly || selectionDisabled}
                          onCheckedChange={() => onTogglePath(change.path)}
                        />
                      ) : null}
                      <button
                        type="button"
                        title={change.path}
                        aria-expanded={isDiffOpen}
                        onClick={() => {
                          setOpenFilePath(isDiffOpen ? null : change.path)
                          setSeenDiffRefresh(diffRefresh)
                          setUserDiffKey(isDiffOpen ? null : diffMountKey(change.path))
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left"
                      >
                        <FileTypeIcon filePath={change.path} className="size-3.5 shrink-0" />
                        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                          <span className="truncate text-xs text-foreground">{fileName}</span>
                          {dirHint ? (
                            <span className="truncate text-2xs text-muted-foreground/75">
                              {dirHint}
                            </span>
                          ) : null}
                        </span>
                        <span
                          className="shrink-0 font-mono text-2xs font-semibold"
                          style={{ color: statusDecorationColor(statusChar) }}
                        >
                          {statusChar}
                        </span>
                      </button>
                    </div>
                    {isDiffOpen ? (
                      <TaskFolderInlineDiff
                        key={JSON.stringify([repo.statusToken, diffRefresh])}
                        route={route}
                        onDiffPending={onDiffPending}
                        root={repo.rootPath}
                        filePath={change.path}
                        untracked={change.untracked}
                        openedByUser={userDiffKey === diffMountKey(change.path)}
                      />
                    ) : null}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      ) : null}
    </section>
  )
}
