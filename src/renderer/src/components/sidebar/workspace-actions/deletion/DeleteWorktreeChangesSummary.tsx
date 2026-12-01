// @protected-copy
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react'
import { Check, Folder } from 'lucide-react'
import { DialogDisclosure } from '@/components/ui/dialog-parts'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'
import { DeleteWorktreeLocalFilesList } from './DeleteWorktreeLocalFilesHint'
import {
  DeleteWorktreeChangesFileList,
  type DeleteWorktreeUnsavedFile
} from './DeleteWorktreeChangesFileList'
import type {
  DeleteWorktreeChangeCheckState,
  DeleteWorktreeDirtyChangePreview
} from './delete-worktree-dirty-change-counts'

export { DeleteWorktreeChangesFileList }

type UnsavedFile = DeleteWorktreeUnsavedFile

/** One consequence sentence, leaving out loss categories absent from the scan results. */
export function deleteWorktreeLossLine(
  changeCount: number | undefined,
  unsavedFileCount: number,
  t: Translate = translate,
  hasIgnoredFiles = false
): string | null {
  const changes =
    changeCount === undefined
      ? null
      : changeCount > 0
        ? t('worktree.delete.loss.changes', '{{count}} uncommitted changes', {
            count: changeCount,
            defaultValue_one: '{{count}} uncommitted change'
          })
        : // A dirty worktree whose files were not counted still loses its changes.
          t('worktree.delete.loss.uncountedChanges', 'Uncommitted changes')
  const files =
    unsavedFileCount > 0
      ? t('worktree.delete.loss.unsavedFiles', '{{count}} unsaved files', {
          count: unsavedFileCount,
          defaultValue_one: '{{count}} unsaved file'
        })
      : null
  if (hasIgnoredFiles) {
    if (changes && files) {
      return t(
        'worktree.delete.loss.allLocalOnly',
        '{{changes}}, {{files}} and local-only files will be lost',
        { changes, files }
      )
    }
    const what = changes ?? files
    return what
      ? t('worktree.delete.loss.withLocalOnly', '{{what}} and local-only files will be lost', {
          what
        })
      : t('worktree.delete.loss.localOnlyOnly', 'Local-only files will be deleted')
  }
  if (changes && files) {
    return t('worktree.delete.loss.both', '{{changes}} and {{files}} will be lost', {
      changes,
      files
    })
  }
  const only = changes ?? files
  return only ? t('worktree.delete.loss.one', '{{what}} will be lost', { what: only }) : null
}

type StatusTone = 'checking' | 'clean' | 'muted' | 'danger'

/** An element's untransformed, fractional layout width. */
function layoutWidth(el: Element): number {
  return Number.parseFloat(getComputedStyle(el).width) || 0
}

/** The on-screen width of an element's text, even where its box clips it. */
function naturalWidth(el: HTMLElement): number {
  const range = document.createRange()
  range.selectNodeContents(el)
  return range.getBoundingClientRect().width
}
// size-3.5 chevron plus the trigger's gap-1.5.
const CHEVRON_ROOM_REM = 1.25

/** What deleting one workspace loses, as one fixed-height line; the files sit behind it. */
export function DeleteWorktreeChangesSummary({
  worktree,
  dirtyChanges,
  unsavedFiles,
  atRiskLocalFilesByIdentity
}: {
  worktree: Worktree
  dirtyChanges: {
    counts: ReadonlyMap<string, number>
    checkStates: ReadonlyMap<string, DeleteWorktreeChangeCheckState>
    previews: ReadonlyMap<string, DeleteWorktreeDirtyChangePreview>
  }
  unsavedFiles: readonly UnsavedFile[]
  atRiskLocalFilesByIdentity: ReadonlyMap<string, DeleteWorktreeLocalFilesState>
}): JSX.Element | null {
  const t = useTranslate()
  const remoteStatusesByWorktree = useAppStore((s) => s.remoteStatusesByWorktree)
  // remoteStatusesByWorktree is keyed by bare worktree.id (not host-qualified), so only trust it for local worktrees.
  const unpushedCount = worktree.hostId
    ? 0
    : Math.max(0, remoteStatusesByWorktree[worktree.id]?.ahead ?? 0)
  const key = worktree.hostId ? getWorktreeHostIdentity(worktree) : worktree.id
  const changeCount = dirtyChanges.counts.get(key)
  const checkState = dirtyChanges.checkStates.get(key)
  const preview = dirtyChanges.previews.get(key)
  const localFilesState = atRiskLocalFilesByIdentity.get(getWorktreeHostIdentity(worktree))
  const atRiskLocalFiles =
    localFilesState?.status === 'complete' ? localFilesState.files : undefined
  const hasRealLoss = changeCount !== undefined || unsavedFiles.length > 0 || unpushedCount > 0
  const [autoOpened, setAutoOpened] = useState(hasRealLoss)
  if (hasRealLoss && !autoOpened) {
    setAutoOpened(true)
  }
  const [userOpenChoice, setUserOpenChoice] = useState<boolean | null>(null)
  const open = userOpenChoice ?? autoOpened
  const [fit, setFit] = useState({ need: 0, room: 0, chevronRoom: 0, noteTooNarrow: false })
  const [focused, setFocused] = useState(false)
  const rowRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)
  const noteRef = useRef<HTMLSpanElement>(null)
  // A long translation can clip the one fixed line; the full sentence then moves into the panel.
  // Measured against the plain line's room whatever form the line is in, so the result never
  // depends on whether the chevron is showing and the two forms can't flip back and forth.
  const measureClipped = useCallback(() => {
    const text = textRef.current
    const line = text?.parentElement
    const row = rowRef.current
    if (!text || !line || !row) {
      return
    }
    const note = noteRef.current
    // Fractional layout widths: whole pixels can round a hair of overflow into "fits", and rects
    // are scaled while the dialog's open animation runs, so divide the transform back out.
    const rowWidth = layoutWidth(row)
    const scale = row.getBoundingClientRect().width / rowWidth || 1
    // Gaps and padding are rem-based, so read them rather than assume 16px type.
    const gap = Number.parseFloat(getComputedStyle(line).columnGap) || 0
    const notePad = note ? Number.parseFloat(getComputedStyle(note).paddingLeft) || 0 : 0
    const rootFont = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    const chevronRoom = CHEVRON_ROOM_REM * rootFont
    const need = (naturalWidth(text) + (note ? naturalWidth(note) : 0)) / scale + notePad
    let fixed = 0
    let items = 0
    for (const child of line.children) {
      if (getComputedStyle(child).position === 'absolute') {
        continue
      }
      items += 1
      if (child !== text && !child.contains(note)) {
        fixed += layoutWidth(child)
      }
    }
    // The note cancels its own gap with a negative margin.
    const gaps = (items - 1 - (note ? 1 : 0)) * gap
    const room = rowWidth - fixed - gaps
    // Squeezed below "· …", the note reads as noise; hide it (the panel still has it).
    const noteTooNarrow = note?.parentElement
      ? layoutWidth(note.parentElement) < 2 * rootFont
      : false
    setFit((current) =>
      current.need === need &&
      current.room === room &&
      current.chevronRoom === chevronRoom &&
      current.noteTooNarrow === noteTooNarrow
        ? current
        : { need, room, chevronRoom, noteTooNarrow }
    )
  }, [])
  // Text changes don't fire ResizeObserver, so remeasure after every render too.
  useLayoutEffect(measureClipped)
  const realLossParts: string[] = []
  if (changeCount !== undefined) {
    realLossParts.push(
      changeCount > 0
        ? t('worktree.delete.loss.uncommittedShort', '{{count}} uncommitted', {
            count: changeCount
          })
        : t('worktree.delete.loss.uncountedShort', 'Uncommitted')
    )
  }
  if (unsavedFiles.length > 0) {
    realLossParts.push(
      t('worktree.delete.loss.unsavedShort', '{{count}} unsaved', { count: unsavedFiles.length })
    )
  }
  if (unpushedCount > 0) {
    realLossParts.push(
      t('worktree.delete.loss.unpushedShort', '{{count}} unpushed', { count: unpushedCount })
    )
  }
  const realLossText = realLossParts.length > 0 ? realLossParts.join(' · ') : null
  const localOnlyCount = atRiskLocalFiles?.count ?? 0
  const localOnlyText =
    localOnlyCount > 0
      ? atRiskLocalFiles?.complete === false
        ? t('components.workspace.delete.localOnlyFiles.countPlus', '{{count}}+ local-only files', {
            count: localOnlyCount
          })
        : t('components.workspace.delete.localOnlyFiles.count', '{{count}} local-only files', {
            count: localOnlyCount,
            defaultValue_one: '{{count}} local-only file'
          })
      : null
  // A refused delete's fallback count is not a finished check, so follow the Git check itself.
  const changesChecking = checkState === 'checking'
  const changesFailed = checkState === 'unavailable'
  const ignoredChecking = localFilesState?.status === 'checking'
  const ignoredFailure =
    localFilesState?.status === 'unsupported'
      ? t('components.workspace.delete.localOnlyFiles.unavailable', 'Local-only files not checked')
      : atRiskLocalFiles && atRiskLocalFiles.count === 0 && !atRiskLocalFiles.complete
        ? t(
            'components.workspace.delete.localOnlyFiles.unchecked',
            'Local-only files could not be fully checked'
          )
        : null
  const checkingLabel = t('components.workspace.delete.changes.checking', 'Checking for changes…')
  const failedLabel = t(
    'components.workspace.delete.changes.unavailable',
    'Changes could not be checked'
  )
  const [tone, text]: [StatusTone, string] | [null, null] = realLossText
    ? ['danger', realLossText]
    : changesFailed
      ? ['danger', failedLabel]
      : localOnlyText
        ? ['muted', localOnlyText]
        : changesChecking || (ignoredChecking && checkState !== 'complete')
          ? ['checking', checkingLabel]
          : // An open panel outlives its last loss (e.g. an autosave), so it never collapses on its own.
            checkState === 'complete'
            ? [
                ignoredFailure ? 'muted' : 'clean',
                t('components.workspace.delete.changes.none', 'No uncommitted changes')
              ]
            : ignoredFailure
              ? ['muted', ignoredFailure]
              : open || focused
                ? ['clean', t('components.workspace.delete.changes.noUnsaved', 'No unsaved files')]
                : [null, null]
  const stillChecking = tone !== 'checking' && (changesChecking || ignoredChecking)
  // Secondary facts stay on the collapsed line so a failed check never hides a known loss.
  const note = [
    (realLossText || changesFailed) && localOnlyText ? localOnlyText : null,
    realLossText && changesFailed ? failedLabel : null,
    text === ignoredFailure ? null : ignoredFailure
  ]
    .filter(Boolean)
    .join(' · ')
  const changedFiles = preview?.files ?? []
  const ignoredPaths = atRiskLocalFiles?.paths ?? atRiskLocalFiles?.samplePaths ?? []
  const hasDetails =
    changedFiles.length > 0 ||
    unsavedFiles.length > 0 ||
    unpushedCount > 0 ||
    ignoredPaths.length > 0
  // An open or focused toggle outlives its last loss, so an autosave never collapses or unfocuses it.
  const keepsToggle = hasDetails || open || focused
  // A toggle that exists only because of clipping takes the chevron's room from the text itself.
  // A toggle kept for its file list also loses the chevron's room.
  const clipped = fit.need > fit.room - (keepsToggle ? fit.chevronRoom : 0)
  const expandable = keepsToggle || clipped
  const hasRow = tone !== null
  useEffect(() => {
    const row = rowRef.current
    if (!row || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(measureClipped)
    observer.observe(row)
    // A font load or font setting change alters text width without resizing the row.
    document.fonts?.addEventListener('loadingdone', measureClipped)
    const fontSetting = new MutationObserver(measureClipped)
    fontSetting.observe(document.documentElement, { attributeFilter: ['style'] })
    return () => {
      observer.disconnect()
      fontSetting.disconnect()
      document.fonts?.removeEventListener('loadingdone', measureClipped)
    }
  }, [hasRow, measureClipped])
  if (!tone) {
    return null
  }
  const fullText = note ? `${text} · ${note}` : text
  const hasChangedOrUnsaved =
    changedFiles.length > 0 || unsavedFiles.length > 0 || unpushedCount > 0
  const hasIgnored = ignoredPaths.length > 0 && atRiskLocalFiles !== undefined
  const showSectionHeaders = hasChangedOrUnsaved && hasIgnored
  const sectionLabelClass =
    'mb-1.5 font-sans text-3xs font-semibold uppercase tracking-wider text-muted-foreground'
  const line = (
    <span className="flex min-w-0 items-center gap-2 leading-5" title={fullText}>
      <span
        aria-hidden="true"
        className={`flex size-4 shrink-0 items-center justify-center ${tone === 'checking' ? 'text-muted-foreground' : ''}`}
      >
        {tone === 'checking' ? (
          <LoadingSpinner className="size-3.5" />
        ) : tone === 'clean' ? (
          <Check className="size-3.5 text-status-success" />
        ) : tone === 'danger' ? (
          <span className="size-1.5 rounded-full bg-destructive" />
        ) : (
          <Folder className="size-4 text-muted-foreground" />
        )}
      </span>
      <span
        ref={textRef}
        className={`min-w-0 truncate leading-5 ${tone === 'danger' ? 'font-medium text-destructive' : ''}`}
      >
        {text}
      </span>
      {note ? (
        // A zero flex basis gives the note only leftover room, so the main sentence stays whole.
        // Its gap is inner padding the outer box can clip, so a zero-width note leaves no gap.
        <span className="-ml-1.5 min-w-0 flex-1 overflow-hidden">
          <span
            ref={noteRef}
            className={`block truncate pl-1.5 leading-5 text-muted-foreground ${fit.noteTooNarrow ? 'invisible' : ''}`}
          >
            · {note}
          </span>
        </span>
      ) : null}
      {stillChecking ? (
        <>
          <span
            aria-hidden="true"
            className="flex shrink-0 -translate-y-[0.5px] text-muted-foreground"
          >
            <LoadingSpinner className="size-3" />
          </span>
          {changesChecking && text === checkingLabel ? null : (
            <span className="sr-only">
              {changesChecking
                ? checkingLabel
                : t(
                    'components.workspace.delete.localOnlyFiles.checking',
                    'Checking local-only files…'
                  )}
            </span>
          )}
        </>
      ) : null}
    </span>
  )
  const toneClassName = tone === 'danger' ? 'text-destructive' : 'text-muted-foreground'
  return (
    <div
      ref={rowRef}
      aria-live="polite"
      className="min-w-0"
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        const row = event.currentTarget
        // Unmount the toggle only after focus lands, or Tab would fall back to the dialog.
        setTimeout(() => setFocused(row.contains(document.activeElement)))
      }}
    >
      {expandable ? (
        <DialogDisclosure
          label={line}
          variant="code"
          status="muted"
          open={open}
          onOpenChange={(next) => {
            setUserOpenChoice(next)
          }}
        >
          {clipped || !hasDetails ? (
            <p
              className={`font-sans text-xs leading-snug text-foreground ${hasDetails ? 'mb-2 border-b border-border/60 pb-2' : ''}`}
            >
              {fullText}
            </p>
          ) : null}
          {hasChangedOrUnsaved && (
            <div>
              {showSectionHeaders && (
                <div className={sectionLabelClass}>
                  {t('worktree.delete.loss.uncountedChanges', 'Uncommitted changes')}
                </div>
              )}
              {unpushedCount > 0 ? (
                <p className="mb-1.5 font-mono text-xs text-destructive">
                  ↑{' '}
                  {t('worktree.delete.unpushedCommitsLine', '{{count}} unpushed commits', {
                    count: unpushedCount,
                    defaultValue_one: '{{count}} unpushed commit'
                  })}
                </p>
              ) : null}
              <DeleteWorktreeChangesFileList preview={preview} unsavedFiles={unsavedFiles} />
            </div>
          )}
          {hasIgnored && (
            <div className={hasChangedOrUnsaved ? 'mt-2.5 border-t border-border/60 pt-2.5' : ''}>
              {showSectionHeaders && (
                <div className={sectionLabelClass}>
                  {t('components.workspace.delete.localOnlyFiles.sectionTitle', 'Local-only files')}
                </div>
              )}
              <MemoLocalFilesList files={atRiskLocalFiles} />
            </div>
          )}
        </DialogDisclosure>
      ) : (
        <p
          className={`flex h-5 min-w-0 items-center gap-1.5 text-[13px] leading-5 ${toneClassName}`}
        >
          {line}
        </p>
      )}
    </div>
  )
}

// The ignored-files list changes only when its scan publishes, never on focus or resize.
const MemoLocalFilesList = memo(DeleteWorktreeLocalFilesList)
