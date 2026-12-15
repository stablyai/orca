import { Check, ChevronDown, RefreshCw } from 'lucide-react'
import type { MultiRepoRepositoryStatus } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'

type TaskFolderRepoFilterBarProps = {
  repositories: readonly MultiRepoRepositoryStatus[]
  totalChanges: number
  selectedRepoRoot: string
  onSelectRepoRoot: (root: string) => void
  refreshing?: boolean
  onRefresh: () => void
  rightSlot?: React.ReactNode
}

export function TaskFolderRepoFilterBar({
  repositories,
  totalChanges,
  selectedRepoRoot,
  onSelectRepoRoot,
  refreshing,
  onRefresh,
  rightSlot
}: TaskFolderRepoFilterBarProps): React.JSX.Element {
  const t = useTranslate()
  const allReposLabel = t('sourceControl.multiRepo.allRepos', 'All repos')
  const selectedRepo =
    selectedRepoRoot === 'all'
      ? null
      : (repositories.find((repo) => repo.rootPath === selectedRepoRoot) ?? null)
  const committedCount = repositories.reduce(
    (count, repo) => count + (repo.committed?.entries.length ?? 0),
    0
  )
  const visibleCommitted = selectedRepo
    ? (selectedRepo.committed?.entries.length ?? 0)
    : committedCount
  const selectedLabel = selectedRepo ? selectedRepo.displayName : allReposLabel

  return (
    <div className="flex items-center gap-1.5 border-b border-border/60 px-3 py-1.5">
      <div className="flex min-w-0 flex-1 items-center">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              className="min-w-0 max-w-full shrink"
              title={selectedLabel}
            >
              <span className="min-w-0 truncate">{selectedLabel}</span>
              <ChevronDown className="size-3 shrink-0 opacity-70" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56 max-w-[calc(100vw-1rem)]">
            <DropdownMenuItem onSelect={() => onSelectRepoRoot('all')}>
              <Check
                className={cn(
                  'size-3.5 shrink-0',
                  selectedRepoRoot === 'all' ? 'opacity-100' : 'opacity-0'
                )}
              />
              <span className="min-w-0 flex-1 truncate">{allReposLabel}</span>
              <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                {totalChanges + committedCount}
              </span>
            </DropdownMenuItem>
            {repositories.map((repo) => {
              const active = selectedRepoRoot === repo.rootPath
              return (
                <DropdownMenuItem
                  key={repo.rootPath}
                  onSelect={() => onSelectRepoRoot(repo.rootPath)}
                >
                  <Check
                    className={cn('size-3.5 shrink-0', active ? 'opacity-100' : 'opacity-0')}
                  />
                  <span className="min-w-0 flex-1 truncate">{repo.displayName}</span>
                  <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
                    {repo.changes.length + (repo.committed?.entries.length ?? 0)}
                  </span>
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuContent>
        </DropdownMenu>
        {visibleCommitted > 0 && (
          <span className="ml-2 hidden truncate text-2xs text-muted-foreground tabular-nums @min-[295px]:block">
            {t('sourceControl.multiRepo.committedCount', '{{count}} committed', {
              count: visibleCommitted
            })}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {rightSlot}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={refreshing}
              onClick={onRefresh}
              aria-label={t('sourceControl.multiRepo.refresh', 'Refresh repositories')}
            >
              <RefreshCw className={cn('size-3', refreshing && 'motion-safe:animate-spin')} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {t('sourceControl.multiRepo.refresh', 'Refresh repositories')}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}
