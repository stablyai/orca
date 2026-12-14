import { memo, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, GitPullRequest, LoaderCircle } from 'lucide-react'
import type { MultiRepoRepositoryStatus } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { basename, dirname } from '@/lib/path'
import { STATUS_COLORS } from '@/lib/source-control/paths/git-path-decoration'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  getTaskFolderMemberDiff,
  type TaskFolderSourceControlRoute
} from '@/runtime/source-control/git/runtime-task-folder-client'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

type TaskFolderRepoCardProps = {
  route: TaskFolderSourceControlRoute
  repo: MultiRepoRepositoryStatus
  showIncludeToggle: boolean
  included: boolean
  onToggleInclude: () => void
  defaultExpanded: boolean
  diffRefresh?: number
  selectionDisabled?: boolean
  stagedOnly?: boolean
  omitted?: ReadonlySet<string>
  onTogglePath?: (path: string) => void
  pushDisabled: boolean
  onPushAndPr: () => void
}

function diffLineClass(line: string): string {
  if (line.startsWith('@@') || line.startsWith('=== ')) {
    return 'bg-muted/60 text-muted-foreground'
  }
  if (line.startsWith('+')) {
    return 'bg-(--diff-added-background) text-(--diff-added)'
  }
  if (line.startsWith('-')) {
    return 'bg-(--diff-removed-background) text-(--diff-removed)'
  }
  return 'text-muted-foreground'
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

const TaskFolderInlineDiff = memo(function TaskFolderInlineDiff({
  route,
  root,
  filePath,
  untracked
}: {
  route: TaskFolderSourceControlRoute
  root: string
  filePath: string
  untracked: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    let disposed = false
    void getTaskFolderMemberDiff(route, { memberRootPath: root, filePath, untracked }).then(
      (result) => {
        if (!disposed) {
          // Suppress repeated path and blob headers, preserving rename, mode and hunk context.
          setText(
            (untracked ? result.diff.split('\n').slice(2).join('\n') : result.diff)
              .replace(
                /^(?:diff --git .*|index [0-9a-f]+\.\.[0-9a-f]+.*|--- .*\n\+\+\+ .*(?=\n@@))\n/gm,
                ''
              )
              .replace(/\n$/, '')
          )
        }
      },
      (error) => {
        if (!disposed) {
          setText(readIpcErrorDetail(error) ?? String(error))
        }
      }
    )
    return () => {
      disposed = true
    }
  }, [route, root, filePath, untracked])
  return (
    <div className="scrollbar-sleek mr-3 my-1 ml-7 max-h-64 overflow-auto rounded-md border border-border/70 bg-background font-mono text-2xs leading-4">
      {text === null ? (
        <div className="flex items-center gap-1.5 px-2.5 py-2 text-muted-foreground">
          <LoaderCircle className="size-3 motion-safe:animate-spin" />
          {t('sourceControl.multiRepo.loadingDiff', 'Loading diff...')}
        </div>
      ) : (
        <pre className="font-mono text-2xs leading-4 whitespace-pre-wrap break-all">
          {(text || t('sourceControl.multiRepo.emptyDiff', 'No textual diff available'))
            .split('\n')
            .map((line, idx) => (
              <div key={idx} className={cn('px-2.5', diffLineClass(line))}>
                {line || ' '}
              </div>
            ))}
        </pre>
      )}
    </div>
  )
})

export function TaskFolderRepoCard({
  route,
  repo,
  showIncludeToggle,
  included,
  onToggleInclude,
  defaultExpanded,
  diffRefresh,
  selectionDisabled,
  stagedOnly,
  omitted,
  onTogglePath,
  pushDisabled,
  onPushAndPr
}: TaskFolderRepoCardProps): React.JSX.Element {
  const t = useTranslate()
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null)
  const [openFilePath, setOpenFilePath] = useState<string | null>(null)
  const isExpanded = expandedOverride ?? defaultExpanded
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

        {showIncludeToggle && !pushDisabled && (
          <span className="opacity-0 transition-opacity group-hover/repo:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={onPushAndPr}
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
        <p className="select-text mx-3 my-2 border-l-2 border-status-warning-border pl-2 text-xs leading-relaxed text-muted-foreground wrap-anywhere">
          {repo.error}
        </p>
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
                        onClick={() => setOpenFilePath(isDiffOpen ? null : change.path)}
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
                        root={repo.rootPath}
                        filePath={change.path}
                        untracked={change.untracked}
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
