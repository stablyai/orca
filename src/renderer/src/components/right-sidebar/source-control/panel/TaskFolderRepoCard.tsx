import { useRef, useState } from 'react'
import { ChevronDown, ChevronRight, GitPullRequest, LoaderCircle } from 'lucide-react'
import type {
  MultiRepoFileChange,
  MultiRepoRepositoryStatus
} from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { basename, dirname } from '@/lib/path'
import { STATUS_COLORS } from '@/lib/source-control/paths/git-path-decoration'
import { useAppStore } from '@/store/index'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  getTaskFolderMemberDiff,
  type TaskFolderSourceControlRoute
} from '@/runtime/source-control/git/runtime-task-folder-client'
import { openUncommittedEntry } from '../listing/open-uncommitted-entry'
import {
  shouldOpenSourceControlRowAsPreview,
  toPermanentSourceControlRowOpenEvent,
  toSourceControlRowOpenEvent,
  type SourceControlRowOpenEvent
} from '../listing/split-open'
import { createSourceControlSplitTargetGroup } from '../listing/use-row-opening'
import { useSourceControlScope } from './worktree-scope'

type TaskFolderRepoCardProps = {
  route: TaskFolderSourceControlRoute
  taskFolderRoot: string
  repo: MultiRepoRepositoryStatus
  showIncludeToggle: boolean
  included: boolean
  onToggleInclude: () => void
  defaultExpanded: boolean
  pushDisabled: boolean
  onPushAndPr: () => void
}

function diffLineClass(line: string): string {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) {
    return 'text-muted-foreground/80'
  }
  if (line.startsWith('+')) {
    return 'bg-status-success-background text-status-success'
  }
  if (line.startsWith('-')) {
    return 'bg-destructive/10 text-destructive'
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

// The row is one file, so a file changed in both areas opens its working-tree diff.
function toTaskFolderEntry(
  repo: MultiRepoRepositoryStatus,
  change: MultiRepoFileChange
): GitStatusEntry {
  const statusChar = change.unstaged ? change.worktreeStatus : change.indexStatus
  return {
    path: repo.relativePath === '.' ? change.path : `${repo.relativePath}/${change.path}`,
    area: change.untracked ? 'untracked' : change.unstaged ? 'unstaged' : 'staged',
    status: change.untracked
      ? 'untracked'
      : statusChar === 'A'
        ? 'added'
        : statusChar === 'D'
          ? 'deleted'
          : 'modified'
  }
}

export function TaskFolderRepoCard({
  route,
  taskFolderRoot,
  repo,
  showIncludeToggle,
  included,
  onToggleInclude,
  defaultExpanded,
  pushDisabled,
  onPushAndPr
}: TaskFolderRepoCardProps): React.JSX.Element {
  const t = useTranslate()
  const scope = useSourceControlScope()
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null)
  const [openFilePath, setOpenFilePath] = useState<string | null>(null)
  const [diffByPath, setDiffByPath] = useState<Record<string, string>>({})
  const [loadingDiffPath, setLoadingDiffPath] = useState<string | null>(null)
  const diffRequestSeqRef = useRef(0)

  const isExpanded = expandedOverride ?? defaultExpanded

  const handleToggleFileDiff = (filePath: string, untracked: boolean): void => {
    if (openFilePath === filePath) {
      setOpenFilePath(null)
      return
    }
    const seq = ++diffRequestSeqRef.current
    setOpenFilePath(filePath)
    setLoadingDiffPath(filePath)
    void getTaskFolderMemberDiff(route, {
      memberRootPath: repo.rootPath,
      filePath,
      untracked
    }).then(
      (res) => {
        if (diffRequestSeqRef.current !== seq) {
          return
        }
        setDiffByPath((prev) => ({
          ...prev,
          [filePath]:
            res.diff.trim() || t('sourceControl.multiRepo.emptyDiff', 'No textual diff available')
        }))
        setLoadingDiffPath(null)
      },
      (error) => {
        if (diffRequestSeqRef.current !== seq) {
          return
        }
        setDiffByPath((prev) => ({
          ...prev,
          [filePath]: error instanceof Error ? error.message : String(error)
        }))
        setLoadingDiffPath(null)
      }
    )
  }

  const handleOpenDiffTab = (
    change: MultiRepoFileChange,
    event: SourceControlRowOpenEvent
  ): void => {
    // Why: the diff tab resolves a file's member repository only on this computer; elsewhere the inline diff is the correct read.
    if (route.target.kind !== 'local') {
      handleToggleFileDiff(change.path, change.untracked)
      return
    }
    // Why: inside a Folder Workspace the tab belongs to the pane showing this card, not the Task Folder's own.
    const placementWorkspaceId = scope?.placementWorkspaceId
    const targetGroupId = createSourceControlSplitTargetGroup(
      placementWorkspaceId ?? route.worktreeId,
      event,
      navigator.userAgent.includes('Mac')
    )
    openUncommittedEntry(
      useAppStore.getState(),
      route.worktreeId,
      taskFolderRoot,
      toTaskFolderEntry(repo, change),
      {
        targetGroupId,
        preview: shouldOpenSourceControlRowAsPreview(event, targetGroupId),
        placementWorkspaceId
      }
    )
  }

  return (
    <section className={cn('transition-opacity', showIncludeToggle && !included && 'opacity-50')}>
      <div className="group/repo flex items-center gap-1.5 px-2.5 py-1.5 hover:bg-accent/40">
        {showIncludeToggle ? (
          <Checkbox
            checked={included}
            onCheckedChange={() => onToggleInclude()}
            aria-label={t('sourceControl.multiRepo.includeRepo', 'Include {{name}} in batch', {
              name: repo.displayName
            })}
          />
        ) : null}
        <button
          type="button"
          onClick={() => setExpandedOverride(!isExpanded)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          {isExpanded ? (
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate text-xs font-semibold text-foreground">{repo.displayName}</span>
          {repo.branch ? (
            <span className="truncate font-mono text-2xs text-muted-foreground">{repo.branch}</span>
          ) : null}
        </button>

        {showIncludeToggle && !included ? (
          <span className="shrink-0 text-2xs text-muted-foreground">
            {t('sourceControl.multiRepo.excluded', 'Excluded')}
          </span>
        ) : null}

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={pushDisabled}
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

        <span className="min-w-4 shrink-0 text-right text-2xs font-medium tabular-nums text-muted-foreground">
          {repo.changes.length}
        </span>
      </div>

      {isExpanded ? (
        <div className="pb-1.5">
          {repo.error ? (
            <p className="px-3 py-1 text-2xs text-destructive wrap-anywhere">{repo.error}</p>
          ) : repo.changes.length === 0 ? (
            <p className="px-3 py-1 text-2xs text-muted-foreground">
              {t('sourceControl.multiRepo.clean', 'Working tree clean')}
            </p>
          ) : (
            <ul>
              {repo.changes.map((change) => {
                const isDiffOpen = openFilePath === change.path
                const diffText = diffByPath[change.path]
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
                        'flex items-center transition-colors hover:bg-accent/60',
                        isDiffOpen && 'bg-accent/50'
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => handleToggleFileDiff(change.path, change.untracked)}
                        aria-expanded={isDiffOpen}
                        aria-label={t(
                          'sourceControl.multiRepo.inlineDiff',
                          'Inline diff for {{name}}',
                          { name: fileName }
                        )}
                        className="flex shrink-0 items-center self-stretch pr-1 pl-2.5 text-muted-foreground hover:text-foreground"
                      >
                        {isDiffOpen ? (
                          <ChevronDown className="size-3" />
                        ) : (
                          <ChevronRight className="size-3" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => handleOpenDiffTab(change, toSourceControlRowOpenEvent(e))}
                        onDoubleClick={(e) => {
                          if (route.target.kind === 'local') {
                            handleOpenDiffTab(change, toPermanentSourceControlRowOpenEvent(e))
                          }
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2 py-1 pr-3 text-left"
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
                      <div className="scrollbar-sleek mx-3 my-1 max-h-52 overflow-auto rounded-md border border-border/70 bg-background font-mono text-2xs leading-relaxed">
                        {loadingDiffPath === change.path ? (
                          <div className="flex items-center gap-1.5 px-2.5 py-2 text-muted-foreground">
                            <LoaderCircle className="size-3 animate-spin" />
                            {t('sourceControl.multiRepo.loadingDiff', 'Loading diff...')}
                          </div>
                        ) : (
                          <pre className="py-1.5 whitespace-pre-wrap break-all">
                            {(diffText ?? '').split('\n').map((line, idx) => (
                              <div key={idx} className={cn('px-2.5', diffLineClass(line))}>
                                {line || ' '}
                              </div>
                            ))}
                          </pre>
                        )}
                      </div>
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
