import { memo, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { PRViewedCheckbox } from '@/components/github/PRViewedCheckbox'
import { isPRFileViewed } from '@/components/github/pr-file-content-size'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { cn } from '@/lib/class-names'
import { basename } from '@/lib/path'
import { STATUS_COLORS } from '@/lib/source-control/paths/git-path-decoration'
import { STATUS_LABELS } from '#shared/git/status/git-status-labels'
import { DiffLineCounts } from '../../source-control/listing/diff-line-counts'
import { asBranchEntry, asGitHubFile, type ChangedFile } from '../review-actions/open-changed-file'

export const PANE_FILE_ROW = 'flex h-9 items-center gap-1 pr-3 pl-2 text-[13px] leading-5'

export function ChangedFileIcon({ file }: { file: ChangedFile }): React.JSX.Element {
  return (
    <FileTypeIcon
      filePath={file.path}
      className="size-4 shrink-0"
      style={{ color: STATUS_COLORS[asBranchEntry(file).status] }}
    />
  )
}

export function ChangedFileStatus({
  file,
  className
}: {
  file: ChangedFile
  className?: string
}): React.JSX.Element {
  const { status } = asBranchEntry(file)
  const color = status === 'added' || status === 'deleted' ? STATUS_COLORS[status] : undefined
  return (
    <span
      className={cn(
        'w-4 shrink-0 text-center text-xs leading-5 font-semibold text-muted-foreground',
        className
      )}
      style={{ color }}
    >
      {STATUS_LABELS[status]}
    </span>
  )
}

/**
 * Keeps the last folders that fit whole and drops the rest. Folders wrap from the right onto hidden lines, and
 * each one covers the "…" of the folder after it, so only the first folder shown has one.
 */
function FolderHint({ path }: { path: string }): React.JSX.Element | null {
  const folders = path.split('/').slice(0, -1)
  if (folders.length === 0) {
    return null
  }
  return (
    <span
      aria-hidden="true"
      className="ml-2 flex h-5 min-w-0 flex-1 basis-0 flex-row-reverse flex-wrap justify-end overflow-hidden bg-inherit isolate text-xs leading-5 text-muted-foreground"
    >
      {/* Holds the first line, so even the last folder wraps away when it doesn't fit. */}
      <span className="w-0">{'\u200b'}</span>
      {folders
        .map((folder, index) => (
          <span
            key={index}
            style={{ zIndex: folders.length - index }}
            className={cn(
              'bg-inherit whitespace-pre',
              index > 0 && "before:inline-block before:w-2 before:text-right before:content-['…']",
              index < folders.length - 1 && '-mr-2'
            )}
          >
            {index > 0 ? `/${folder}` : folder}
          </span>
        ))
        .toReversed()}
    </span>
  )
}

type ChangesPaneFileProps = {
  id: string
  file: ChangedFile
  folded: boolean
  /** The editor beside the sidebar shows this file's diff. */
  current: boolean
  viewedPending: boolean
  onFold: (path: string, folded: boolean) => void
  onOpen?: (file: ChangedFile) => void
  onViewed?: (path: string, viewed: boolean) => void
  renderBody?: (file: ChangedFile) => ReactNode
}

export const ChangesPaneFile = memo(function ChangesPaneFile({
  id,
  file,
  folded,
  current,
  viewedPending,
  onFold,
  onOpen,
  onViewed,
  renderBody
}: ChangesPaneFileProps): React.JSX.Element {
  const { path, oldPath, added, removed } = asBranchEntry(file)
  const githubFile = asGitHubFile(file)
  const name = basename(path)
  const title = oldPath && oldPath !== path ? `${oldPath} → ${path}` : path
  const viewed = githubFile ? isPRFileViewed(githubFile) : false
  const hasViewedBox = Boolean(githubFile && onViewed)
  const Chevron = folded ? ChevronRight : ChevronDown
  return (
    <section id={id} className="border-b border-border">
      <div
        data-current={current || undefined}
        onClick={() => onFold(path, !folded)}
        className={cn(
          PANE_FILE_ROW,
          'sticky top-0 z-10 cursor-pointer',
          // Solid, because the diff scrolls under it.
          current
            ? 'bg-accent'
            : 'bg-sidebar hover:bg-[color-mix(in_srgb,var(--accent)_40%,var(--sidebar))]'
        )}
      >
        <button
          type="button"
          aria-expanded={!folded}
          aria-label={path}
          onClick={(event) => {
            event.stopPropagation()
            onFold(path, !folded)
          }}
          className="flex h-5 w-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <Chevron aria-hidden="true" className="size-3.5" />
        </button>
        <ChangedFileIcon file={file} />
        <span className="flex min-w-0 flex-1 items-baseline bg-inherit">
          {onOpen ? (
            <button
              type="button"
              title={title}
              data-file-name
              onClick={(event) => {
                event.stopPropagation()
                onOpen(file)
              }}
              className="min-w-0 truncate rounded-sm outline-none hover:underline hover:underline-offset-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              {name}
            </button>
          ) : (
            <span title={title} className="min-w-0 truncate">
              {name}
            </span>
          )}
          <FolderHint path={path} />
        </span>
        <DiffLineCounts added={added} removed={removed} size="sm" />
        {/* The narrowest pane keeps the name readable; the icon's color still tells the status. */}
        <ChangedFileStatus file={file} className={cn(hasViewedBox && '@max-[240px]:hidden')} />
        {hasViewedBox ? (
          <PRViewedCheckbox
            compact
            checked={viewed}
            pending={viewedPending}
            filePath={path}
            onToggle={() => onViewed?.(path, !viewed)}
          />
        ) : null}
      </div>
      {/* Hidden, not unmounted: a diff keeps the lines the user opened. */}
      {renderBody ? <div hidden={folded}>{renderBody(file)}</div> : null}
    </section>
  )
})
