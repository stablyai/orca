import { useId, useState } from 'react'
import { ChevronRight, Folder } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { RemovalUnsavedFile } from './other-window-unsaved-files'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { useDeleteWorktreeDirtyChanges } from './use-delete-worktree-dirty-changes'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'
import { isFolderWorkspaceDelete } from './delete-worktree-dialog-copy'
import { summarizeLineageLoss } from './delete-worktree-lineage-summary'
import {
  DeleteWorktreeLineageRow,
  StatusSegmentList,
  type WorktreeReviewRow
} from './DeleteWorktreeLineageRow'

export function DeleteWorktreeLineageReview({
  parent,
  descendants,
  directChildIdentities,
  repos,
  dirtyChanges,
  atRiskLocalFilesByIdentity,
  unsavedFiles,
  keepChildren
}: {
  parent: Worktree
  descendants: readonly Worktree[]
  directChildIdentities: ReadonlySet<string>
  repos: readonly Repo[]
  dirtyChanges: ReturnType<typeof useDeleteWorktreeDirtyChanges>
  atRiskLocalFilesByIdentity: ReadonlyMap<string, DeleteWorktreeLocalFilesState>
  unsavedFiles: readonly RemovalUnsavedFile[]
  keepChildren: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const listId = useId()
  const unsavedByWorkspace = Map.groupBy(unsavedFiles, (file) => file.worktreeId)

  const rows = [parent, ...descendants].map((worktree): WorktreeReviewRow => {
    const identity = getWorktreeHostIdentity(worktree)
    const changeKey = worktree.hostId ? identity : worktree.id
    const isParent = worktree === parent
    const kept = !isParent && (keepChildren || worktree.isMainWorktree)
    const isFolder = isFolderWorkspaceDelete(repos, worktree)
    return {
      worktree,
      identity,
      isParent,
      isDirectChild: directChildIdentities.has(identity),
      isFolder,
      kept,
      changeCount: dirtyChanges.counts.get(changeKey),
      checkState: dirtyChanges.checkStates.get(changeKey),
      preview: dirtyChanges.previews.get(changeKey),
      ignored: atRiskLocalFilesByIdentity.get(identity),
      unsaved: unsavedByWorkspace.get(worktree.id) ?? []
    }
  })

  const activeRows = rows.filter((row) => !row.kept)
  const { hasUncommitted, segments: summarySegments } = summarizeLineageLoss(activeRows, t)
  // Before the state below: after it, the compiler would redraw every row on each click.
  const summaryAnnouncement = summarySegments.map((s) => s.text).join(' · ')

  // Latch auto-open on established uncommitted risk so async status updates never collapse focus.
  const [autoOpened, setAutoOpened] = useState(hasUncommitted)
  if (hasUncommitted && !autoOpened) {
    setAutoOpened(true)
  }
  const [userOpenChoice, setUserOpenChoice] = useState<boolean | null>(null)
  const listOpen = userOpenChoice ?? autoOpened
  const [expandedByIdentity, setExpandedByIdentity] = useState<Record<string, boolean>>({})

  return (
    <div className="min-w-0 border-y border-border">
      <span className="sr-only" aria-live="polite">
        {summaryAnnouncement}
      </span>
      <button
        type="button"
        aria-expanded={listOpen}
        aria-controls={listId}
        onClick={() => {
          setUserOpenChoice(!listOpen)
        }}
        className="group flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-2 py-2 text-left text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
          <Folder className="size-4 text-muted-foreground" />
        </span>
        <StatusSegmentList segments={summarySegments} wrap className="flex-1 text-left" />
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:text-foreground motion-reduce:transition-none',
            listOpen && 'rotate-90 text-foreground'
          )}
        />
      </button>

      <div id={listId} hidden={!listOpen}>
        {listOpen ? (
          <ul
            aria-label={t('worktree.delete.workspacesToReview', 'Workspaces to review')}
            className="scrollbar-sleek max-h-56 divide-y divide-border/60 overflow-y-auto border-t border-border/60"
          >
            {rows.map((row) => (
              <DeleteWorktreeLineageRow
                key={row.identity}
                row={row}
                isExpanded={!!expandedByIdentity[row.identity]}
                keepChildren={keepChildren}
                onToggle={() =>
                  setExpandedByIdentity((prev) => ({
                    ...prev,
                    [row.identity]: !prev[row.identity]
                  }))
                }
              />
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  )
}
