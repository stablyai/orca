import React, { useCallback, useMemo, type Dispatch, type SetStateAction } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupFailure } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import {
  buildWorkspaceCleanupPickRows,
  isWorkspaceCleanupBulkExcluded,
  queryWorkspaceCleanupPickRows,
  toggleWorkspaceCleanupShownSelection,
  WORKSPACE_CLEANUP_PRESETS,
  type WorkspaceCleanupPreset
} from '../browse/workspace-cleanup-presets'
import { WorkspaceCleanupCandidateList } from '../candidate-list/workspace-cleanup-candidate-list'
import {
  CandidateRow,
  type WorkspaceCleanupDeletionPhase
} from '../candidate-list/workspace-cleanup-candidate-row'
import { WorkspaceCleanupDialogHeader } from './workspace-cleanup-dialog-header'
import { WorkspaceCleanupSkeletonRows } from './workspace-cleanup-dialog-notices'
import { WorkspaceCleanupPickFooter } from './workspace-cleanup-pick-footer'

/** Never saved: the dialog always opens on All, oldest first, with an empty search. */
export type WorkspaceCleanupPickView = {
  preset: WorkspaceCleanupPreset
  query: string
  newestFirst: boolean
}
export const DEFAULT_WORKSPACE_CLEANUP_PICK_VIEW: WorkspaceCleanupPickView = {
  preset: 'all',
  query: '',
  newestFirst: false
}

export function WorkspaceCleanupPickStep({
  candidates,
  now,
  loading,
  view,
  onViewChange,
  selectedIds,
  setSelectedIds,
  setBulkPickedIds,
  deletionPhaseByIdentity,
  rowFailures,
  deleteBlocked,
  header,
  banners,
  onClose,
  onDelete,
  onDeleteAnyway
}: {
  candidates: readonly WorkspaceCleanupCandidate[]
  /** The dialog's "as of" clock, so idle and age labels agree. */
  now: number
  loading: boolean
  view: WorkspaceCleanupPickView
  onViewChange: Dispatch<SetStateAction<WorkspaceCleanupPickView>>
  /** One set across every preset and search; hiding a row never unticks it. */
  selectedIds: ReadonlySet<string>
  setSelectedIds: Dispatch<SetStateAction<Set<string>>>
  /** Rows Select-all ticked, so a later hold can untick them without touching manual ticks. */
  setBulkPickedIds: Dispatch<SetStateAction<Set<string>>>
  deletionPhaseByIdentity: Readonly<Record<string, WorkspaceCleanupDeletionPhase>>
  rowFailures: Readonly<Record<string, WorkspaceCleanupFailure>>
  deleteBlocked: boolean
  header: Omit<React.ComponentProps<typeof WorkspaceCleanupDialogHeader>, 'title' | 'onClose'>
  banners?: React.ReactNode
  onClose: () => void
  onDelete: (candidates: WorkspaceCleanupCandidate[]) => void
  onDeleteAnyway: (candidate: WorkspaceCleanupCandidate) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [scrollElement, setScrollElement] = React.useState<HTMLDivElement | null>(null)
  const rows = useMemo(() => buildWorkspaceCleanupPickRows(candidates, now), [candidates, now])
  const { shown, counts } = useMemo(
    () => queryWorkspaceCleanupPickRows(rows, view.query, view.preset, view.newestFirst),
    [rows, view]
  )
  const selected = useMemo(
    () =>
      rows.filter(
        (row) =>
          !row.locked && selectedIds.has(row.identity) && !deletionPhaseByIdentity[row.identity]
      ),
    [deletionPhaseByIdentity, rows, selectedIds]
  )
  const bulk = shown.filter(
    (row) =>
      !row.locked &&
      !isWorkspaceCleanupBulkExcluded(row.candidate) &&
      !deletionPhaseByIdentity[row.identity]
  )
  const allShownSelected = bulk.length > 0 && bulk.every((row) => selectedIds.has(row.identity))
  const anyShownSelected = shown.some((row) => selectedIds.has(row.identity))
  const toggleSelected = useCallback(
    (identity: string) => {
      setBulkPickedIds((current) => {
        const next = new Set(current)
        return next.delete(identity) ? next : current
      })
      setSelectedIds((current) => {
        const next = new Set(current)
        return next.delete(identity) ? next : next.add(identity)
      })
    },
    [setBulkPickedIds, setSelectedIds]
  )
  const presetLabels: Record<WorkspaceCleanupPreset, string> = {
    all: t('components.workspace.cleanup.browse.presetAll', 'All'),
    merged: t('auto.components.workspace.cleanup.WorkspaceCleanupDialog.mergedStatus', 'Merged'),
    idle: t('components.workspace.cleanup.browse.presetIdle', 'Idle 30d+'),
    clean: t('components.workspace.cleanup.row.noChanges', 'No changes'),
    changed: t('components.workspace.cleanup.browse.presetChanged', 'Has changes')
  }
  // Locked rows the list doesn't show; a stopped distro's kept rows are listed.
  const lockedCount = candidates.length - rows.length
  const sortLabels = {
    oldest: t('components.workspace.cleanup.browse.sortOldest', 'Oldest first'),
    newest: t('components.workspace.cleanup.browse.sortNewest', 'Newest first')
  }
  return (
    <>
      <WorkspaceCleanupDialogHeader
        {...header}
        title={t('components.workspace.cleanup.review.title', 'Review workspaces')}
        loading={loading}
        leading={
          <Checkbox
            checked={allShownSelected || (anyShownSelected && 'indeterminate')}
            disabled={bulk.length === 0 && !anyShownSelected}
            aria-label={t('components.workspace.cleanup.selectAll.all', 'Select all {{count}}', {
              count: bulk.length
            })}
            onCheckedChange={() => {
              const next = toggleWorkspaceCleanupShownSelection(
                selectedIds,
                shown.map((row) => row.identity),
                bulk.map((row) => row.identity)
              )
              const added = bulk.filter((row) => !selectedIds.has(row.identity))
              setBulkPickedIds(
                (current) => new Set([...current, ...added.map((row) => row.identity)])
              )
              setSelectedIds(next)
            }}
          />
        }
        meta={t('components.workspace.cleanup.browse.shown', '{{count}} shown', {
          count: shown.length
        })}
        onClose={onClose}
      />
      {banners}
      <div className="flex flex-wrap gap-1.5 px-4 pb-2">
        {WORKSPACE_CLEANUP_PRESETS.map((preset) => (
          <Button
            key={preset}
            variant={view.preset === preset ? 'default' : 'secondary'}
            size="pill"
            aria-pressed={view.preset === preset}
            onClick={() => onViewChange((current) => ({ ...current, preset }))}
          >
            {presetLabels[preset]}
            <span className="tabular-nums opacity-60">{counts[preset]}</span>
          </Button>
        ))}
      </div>
      <div className="flex items-center gap-2 px-4 pb-2">
        <Input
          value={view.query}
          onChange={(event) =>
            onViewChange((current) => ({ ...current, query: event.target.value }))
          }
          placeholder={t('components.workspace.cleanup.browse.searchLabel', 'Search workspaces')}
          aria-label={t('components.workspace.cleanup.browse.searchLabel', 'Search workspaces')}
          density="compact"
          data-workspace-cleanup-search
          className="min-w-0 flex-1"
        />
        <Select
          value={view.newestFirst ? 'newest' : 'oldest'}
          onValueChange={(value) =>
            onViewChange((current) => ({ ...current, newestFirst: value === 'newest' }))
          }
        >
          <SelectTrigger
            size="xs"
            className="shrink-0"
            aria-label={t('components.workspace.cleanup.browse.sortBy', 'Sort by')}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="oldest">{sortLabels.oldest}</SelectItem>
            <SelectItem value="newest">{sortLabels.newest}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <ScrollArea
        className="min-h-0 flex-1"
        // Why: the viewport's table wrapper grows to the longest name, so rows would never truncate.
        viewportClassName="[&>div]:!block"
        viewportRef={setScrollElement}
      >
        {loading && candidates.length === 0 ? (
          <WorkspaceCleanupSkeletonRows />
        ) : shown.length === 0 ? (
          // Locked rows exist when only the footer count can show them; never call that empty.
          rows.length === 0 && lockedCount > 0 ? null : (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">
              {rows.length === 0
                ? t('components.workspace.cleanup.browse.noWorkspaces', 'No workspaces found.')
                : t(
                    'components.workspace.cleanup.browse.noMatches',
                    'No workspaces match these filters.'
                  )}
            </p>
          )
        ) : (
          <WorkspaceCleanupCandidateList
            rows={shown}
            getRowKey={(row) => row.identity}
            estimatedRowHeight={40}
            scrollElement={scrollElement}
            renderRow={(row) => (
              <CandidateRow
                key={row.identity}
                row={row}
                now={now}
                deletionPhase={deletionPhaseByIdentity[row.identity]}
                failure={rowFailures[row.identity]}
                selected={selectedIds.has(row.identity)}
                onToggleSelected={toggleSelected}
                onDeleteAnyway={onDeleteAnyway}
              />
            )}
          />
        )}
      </ScrollArea>
      {lockedCount > 0 ? (
        <p className="px-4 pt-2 text-xs text-muted-foreground">
          {t('components.workspace.cleanup.browse.undeletable', "{{count}} can't be deleted", {
            count: lockedCount
          })}
        </p>
      ) : null}
      <WorkspaceCleanupPickFooter
        selectedCount={selected.length}
        unsavedCount={selected.filter((row) => row.presets.has('changed')).length}
        deleteBlocked={deleteBlocked}
        onClose={onClose}
        onDelete={() => onDelete(selected.map((row) => row.candidate))}
      />
    </>
  )
}
