import React from 'react'
import { FileDiff } from 'lucide-react'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { DiffLineCounts } from '@/components/right-sidebar/source-control/listing/diff-line-counts'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { GitFileStatus } from '../../../../../../shared/git/status/git-status-types'
import type {
  SessionUncommittedFile,
  WorktreeSessionsUncommittedSummary
} from '../../../../../../shared/agent-status/session-uncommitted-changes'

const MAX_PREVIEW_FILES = 6

const STATUS_LETTER: Record<GitFileStatus, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
  untracked: 'U'
}

const STATUS_COLOR_VAR: Record<GitFileStatus, string> = {
  modified: 'var(--git-decoration-modified)',
  added: 'var(--git-decoration-added)',
  deleted: 'var(--git-decoration-deleted)',
  renamed: 'var(--git-decoration-renamed)',
  copied: 'var(--git-decoration-copied)',
  untracked: 'var(--git-decoration-untracked)'
}

function splitFileDisplay(filePath: string): { name: string; dir: string } {
  const slash = filePath.lastIndexOf('/')
  if (slash === -1) {
    return { name: filePath, dir: '' }
  }
  return { name: filePath.slice(slash + 1), dir: filePath.slice(0, slash) }
}

export function UncommittedFilesPreviewList({
  files
}: {
  files: readonly SessionUncommittedFile[]
}): React.JSX.Element {
  const t = useTranslate()
  const shown = files.slice(0, MAX_PREVIEW_FILES)
  const hiddenCount = files.length - shown.length
  return (
    <div className="mt-1.5 space-y-1">
      {shown.map((file) => {
        const { name, dir } = splitFileDisplay(file.path)
        return (
          <div key={file.path} className="flex min-w-0 items-center gap-1.5">
            <span
              className="w-3 shrink-0 text-center font-mono text-3xs font-semibold leading-none"
              style={{ color: STATUS_COLOR_VAR[file.status] }}
              aria-hidden="true"
            >
              {STATUS_LETTER[file.status]}
            </span>
            <span className="flex min-w-0 flex-1 items-baseline gap-1 overflow-hidden font-mono">
              <span className="shrink-0 truncate text-2xs font-medium text-foreground">{name}</span>
              {dir ? (
                <span className="min-w-0 truncate text-3xs text-muted-foreground">{dir}</span>
              ) : null}
            </span>
            <DiffLineCounts added={file.added} removed={file.removed} />
          </div>
        )
      })}
      {hiddenCount > 0 ? (
        <div className="pt-0.5 text-3xs text-muted-foreground">
          {t('sidebar.sessionUncommitted.moreFiles', '+{{count}} more files', {
            count: hiddenCount,
            defaultValue_one: '+{{count}} more file'
          })}
        </div>
      ) : null}
    </div>
  )
}

export const SessionUncommittedChangesBadge = React.memo(function SessionUncommittedChangesBadge({
  files,
  side = 'right',
  highlighted = false,
  defaultOpen = false,
  className
}: {
  files: readonly SessionUncommittedFile[]
  side?: 'right' | 'bottom' | 'top' | 'left'
  highlighted?: boolean
  defaultOpen?: boolean
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const count = files.length
  if (count === 0) {
    return null
  }
  const summaryLabel = t('sidebar.sessionUncommitted.title', '{{count}} uncommitted files', {
    count,
    defaultValue_one: '{{count}} uncommitted file'
  })
  return (
    <HoverCard openDelay={250} closeDelay={100} defaultOpen={defaultOpen}>
      <HoverCardTrigger asChild>
        <span
          data-session-uncommitted-badge=""
          aria-label={summaryLabel}
          className={cn(
            'inline-flex shrink-0 items-center gap-0.5 rounded-full border px-1.5 py-[1px] font-mono text-3xs leading-none font-medium tabular-nums select-none',
            'border-[color:color-mix(in_srgb,var(--git-decoration-modified)_28%,transparent)] bg-[color:color-mix(in_srgb,var(--git-decoration-modified)_10%,transparent)] text-[color:var(--git-decoration-modified)]',
            highlighted &&
              'border-[color:color-mix(in_srgb,var(--git-decoration-modified)_38%,transparent)] bg-[color:color-mix(in_srgb,var(--git-decoration-modified)_15%,transparent)]',
            className
          )}
        >
          <FileDiff aria-hidden="true" className="size-2.5 shrink-0" />
          <span>{count}</span>
        </span>
      </HoverCardTrigger>
      <HoverCardContent
        side={side}
        sideOffset={8}
        variant="row-details"
        className="w-72"
        onClick={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
            <FileDiff
              aria-hidden="true"
              className="size-3.5 shrink-0 text-[color:var(--git-decoration-modified)]"
            />
            {summaryLabel}
          </span>
        </div>
        <p className="mt-0.5 text-3xs text-muted-foreground">
          {t('sidebar.sessionUncommitted.subtitle', 'Unhandled code changes from this session')}
        </p>
        <UncommittedFilesPreviewList files={files} />
      </HoverCardContent>
    </HoverCard>
  )
})

export function formatWorktreeUncommittedSummary(
  summary: WorktreeSessionsUncommittedSummary,
  t: Translate
): string {
  const filesLabel = t('sidebar.agentMarkStack.fileCount', '{{count}} files', {
    count: summary.fileCount,
    defaultValue_one: '{{count}} file'
  })
  return t(
    'sidebar.agentMarkStack.uncommittedSummary',
    '{{sessions}} sessions with uncommitted changes ({{files}})',
    {
      sessions: summary.sessionCount,
      files: filesLabel,
      count: summary.sessionCount,
      defaultValue_one: '{{sessions}} session with uncommitted changes ({{files}})'
    }
  )
}

export function WorktreeUncommittedChangesChip({
  fileCount
}: {
  fileCount: number
}): React.JSX.Element {
  return (
    <span
      data-worktree-uncommitted-summary=""
      className="ml-0.5 inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[color:color-mix(in_srgb,var(--git-decoration-modified)_28%,transparent)] bg-[color:color-mix(in_srgb,var(--git-decoration-modified)_10%,transparent)] px-1 py-[1px] font-mono text-3xs leading-none font-medium tabular-nums text-[color:var(--git-decoration-modified)]"
    >
      <FileDiff aria-hidden="true" className="size-2.5 shrink-0" />
      <span>{fileCount}</span>
    </span>
  )
}
