import { useMemo, useRef, useState } from 'react'
import { ArrowUp, Check, ChevronDown, CircleHelp, RefreshCw } from 'lucide-react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  getTaskFolderStatus,
  taskFolderSourceControlTarget
} from '@/runtime/source-control/git/runtime-task-folder-client'
import { Badge } from '@/components/ui/badge'
import type { TaskFolderMemberCheckout } from '../../../../../../shared/project/task-folder/task-folder-types'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'

type RepoSummary = { changed: number; ahead: number | null }

function RepoChanges({ summary }: { summary: RepoSummary | undefined }) {
  const t = useTranslate()
  const { changed, ahead } = summary ?? { changed: 0, ahead: null }
  return (
    <>
      {changed > 0 ? (
        <Badge
          variant="secondary"
          aria-label={t(
            'auto.components.editor.CombinedDiffViewer.changedFiles',
            '{{count}} changed files',
            {
              count: changed,
              defaultValue_one: '{{count}} changed file'
            }
          )}
        >
          {changed}
        </Badge>
      ) : null}
      {ahead === null ? (
        <CircleHelp
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-label={t('sourceControl.multiRepo.unavailable', 'Unavailable')}
        />
      ) : ahead > 0 ? (
        <span
          className="inline-flex shrink-0 items-center text-2xs tabular-nums"
          aria-label={t(
            'auto.components.right.sidebar.SourceControl.commitsAheadShort',
            '{{count}} ahead',
            {
              count: ahead,
              defaultValue_one: '{{count}} ahead'
            }
          )}
        >
          <ArrowUp className="size-3" />
          {ahead}
        </span>
      ) : null}
    </>
  )
}

export function TaskFolderRepoPicker({
  hostId,
  worktreeId,
  workspaceRoot,
  gitMembers,
  selected,
  pick
}: {
  hostId: ExecutionHostId
  worktreeId: string
  workspaceRoot: string
  gitMembers: readonly TaskFolderMemberCheckout[]
  selected: TaskFolderMemberCheckout
  pick: (checkoutPath: string) => void
}) {
  const t = useTranslate()
  const [summaries, setSummaries] = useState<Map<string, RepoSummary> | null>(null)
  const [hideClean, setHideClean] = useState(false)
  const [reading, setReading] = useState(false)
  const menuSession = useRef(0)

  // Older hosts may run a full Git status. Only scan other checkouts on explicit request.
  async function checkAllRepositories() {
    const target = taskFolderSourceControlTarget(hostId)
    if (!target) {
      setSummaries(new Map())
      return
    }
    const session = menuSession.current
    const next = new Map<string, RepoSummary>()
    setReading(true)
    setSummaries(null)
    try {
      const { repositories } = await getTaskFolderStatus(
        { target, worktreeId, hostId },
        { workspaceRoot, members: gitMembers, includeStatusTokens: false }
      )
      for (const repo of repositories) {
        if (repo.error === undefined) {
          const unknown = !repo.upstreamCompared && repo.ahead === 0
          next.set(repo.rootPath, {
            changed: repo.changes.length,
            ahead: unknown ? null : repo.ahead
          })
        }
      }
    } catch {
      next.clear()
    }
    if (session === menuSession.current) {
      setSummaries(next)
    }
    setReading(false)
  }

  const duplicateDisplayNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const member of gitMembers) {
      counts.set(member.displayName, (counts.get(member.displayName) ?? 0) + 1)
    }
    return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([name]) => name))
  }, [gitMembers])
  const notClean = gitMembers.filter((member) => {
    const summary = summaries?.get(member.checkoutPath)
    return !summary || summary.changed > 0 || summary.ahead !== 0
  })
  const canFilter = notClean.length > 0 && notClean.length < gitMembers.length
  const visible = hideClean && canFilter ? notClean : gitMembers
  const selectedLabel = duplicateDisplayNames.has(selected.displayName)
    ? `${selected.displayName} · ${selected.relativePath}`
    : selected.displayName

  return (
    <div className="flex min-w-0 items-center gap-1 border-b border-border/60 px-3 py-1.5">
      {gitMembers.length > 1 ? (
        <DropdownMenu
          onOpenChange={(open) => {
            if (!open) {
              menuSession.current++
              setSummaries(null)
            }
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              className="min-w-0 max-w-full shrink"
              title={selected.checkoutPath}
              aria-label={`${t('sourceControl.multiRepo.selectRepo', 'Select repository')}, ${selectedLabel}`}
            >
              <span className="min-w-0 truncate">{selectedLabel}</span>
              <ChevronDown className="size-3 shrink-0 opacity-70" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64 max-w-[calc(100vw-1rem)]">
            <DropdownMenuItem
              disabled={reading}
              onSelect={(event) => {
                event.preventDefault()
                void checkAllRepositories()
              }}
            >
              <RefreshCw className={cn('size-3.5', reading && 'animate-spin')} />
              {reading
                ? t('sourceControl.multiRepo.loadingOverview', 'Checking repositories…')
                : t('sourceControl.multiRepo.checkAll', 'Check all repositories')}
            </DropdownMenuItem>
            {summaries ? (
              <DropdownMenuCheckboxItem
                checked={hideClean && canFilter}
                disabled={!canFilter}
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={(checked) => setHideClean(checked === true)}
              >
                {t('sourceControl.multiRepo.hideClean', 'Hide clean repositories')}
              </DropdownMenuCheckboxItem>
            ) : null}
            <DropdownMenuSeparator />
            {visible.map((member) => (
              <DropdownMenuItem
                key={`${member.memberId}::${member.checkoutPath}`}
                title={member.checkoutPath}
                onSelect={() => pick(member.checkoutPath)}
              >
                <Check
                  className={cn(
                    'size-3.5 shrink-0',
                    member === selected ? 'opacity-100' : 'opacity-0'
                  )}
                />
                <span className="min-w-0 flex-1 truncate">{member.displayName}</span>
                {duplicateDisplayNames.has(member.displayName) ? (
                  <span className="max-w-24 shrink-0 truncate text-2xs text-muted-foreground">
                    {member.relativePath}
                  </span>
                ) : null}
                {summaries ? <RepoChanges summary={summaries.get(member.checkoutPath)} /> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span
          className="min-w-0 truncate text-xs font-medium text-foreground"
          title={selected.checkoutPath}
        >
          {selected.displayName}
        </span>
      )}
    </div>
  )
}
