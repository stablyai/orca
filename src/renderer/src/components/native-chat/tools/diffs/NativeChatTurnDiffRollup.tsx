import { useCallback, useId, useMemo, useRef, type KeyboardEvent } from 'react'
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { NATIVE_CHAT_TURN_DIFF_SETTING_SECTION_ID } from '../../../settings/chat/native-chat-turn-diff-setting-target'
import { formatDiffLineCountsLabel } from '../../../right-sidebar/source-control/listing/diff-line-counts'
import { NativeChatDiffCard } from './NativeChatDiffCard'
import { warmNativeChatDiffCard } from './native-chat-diff-card-body-preload'
import {
  computeTurnDiffDisplayPaths,
  useTurnDiffExpandedSet,
  type TurnDiffDisplayPath
} from './native-chat-turn-diff-paths'
import { useNativeChatChangedFileOpen } from '../../files/use-native-chat-changed-file-open'
import { useNativeChatFileOpen } from '../../links/actions/native-chat-link-click-context'
import {
  NativeChatCardHideButton,
  NATIVE_CHAT_HIDEABLE_CARD_CLASS
} from '../../messages/disclosure/NativeChatCardHideButton'
import { useNativeChatDisclosure } from '../../messages/disclosure/native-chat-disclosure-store'
import { NATIVE_CHAT_TURN_DIFF_SHOWN_FILES } from '../../viewport/virtualization/native-chat-row-height-estimate'
import {
  nativeChatTurnDiffEditFile,
  type NativeChatTurnDiff,
  type NativeChatTurnDiffFile
} from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { visibleWithOverflow } from '../../../../../../shared/list-overflow'

const RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
const GHOST_BTN = cn(
  'cursor-pointer rounded-md px-2 py-0.5 text-xs font-medium text-muted-foreground hover:bg-accent/40 hover:text-chat-foreground',
  RING
)
const DIFF_BTN = cn(
  'ml-auto inline-flex min-h-6.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-md pl-2 pr-1 text-muted-foreground hover:bg-accent/40 hover:text-chat-foreground',
  RING
)
const OPEN_BTN = cn(
  'group/open flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-0.5 text-left',
  RING
)

function TurnDiffCounts({
  added,
  removed,
  aligned = false,
  sr = true
}: {
  added: number
  removed: number
  aligned?: boolean
  sr?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const add = Math.max(added, 0)
  const del = Math.max(removed, 0)
  if (add === 0 && del === 0 && !aligned) {
    return null
  }
  const layout = aligned
    ? 'inline-grid grid-cols-[minmax(2ch,auto)_minmax(2ch,auto)] gap-1.5 text-right'
    : 'inline-flex items-baseline gap-1.5'
  return (
    <span
      className={cn(
        'shrink-0 font-mono text-xs font-medium tabular-nums whitespace-nowrap',
        layout
      )}
    >
      <span aria-hidden="true" className="contents">
        {add > 0 ? (
          <span className="text-chat-diff-added">+{add}</span>
        ) : aligned ? (
          <span className="select-none text-transparent">+0</span>
        ) : null}
        {del > 0 ? (
          <span className="text-chat-diff-removed">-{del}</span>
        ) : aligned ? (
          <span className="select-none text-transparent">-0</span>
        ) : null}
      </span>
      {sr && (add > 0 || del > 0) ? (
        <span className="sr-only">{formatDiffLineCountsLabel(add, del, t)}</span>
      ) : null}
    </span>
  )
}

function TurnDiffFileRow({
  file,
  displayPath,
  open,
  aligned,
  patchId,
  onToggle
}: {
  file: NativeChatTurnDiffFile
  displayPath: TurnDiffDisplayPath
  open: boolean
  aligned: boolean
  patchId: string
  onToggle: (file: NativeChatTurnDiffFile, next: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const descId = useId()
  // Deleted by this turn: nothing to open, though counts and chevron still toggle the removal diff.
  const openAction = useNativeChatChangedFileOpen(file.path, !file.deleted)
  const hasCounts = file.added > 0 || file.removed > 0
  const deletedLabel = t('components.native-chat.turnDiff.deleted', 'Deleted')
  const diffLabel = open
    ? t('components.native-chat.turnDiff.hideDiff', 'Hide diff: {{path}}', { path: file.path })
    : t('components.native-chat.turnDiff.showDiff', 'Show diff: {{path}}', { path: file.path })
  const identity = (
    <>
      <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
        <FileTypeIcon filePath={file.path} className="size-3.5 shrink-0" />
      </span>
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-x-clip">
        <span
          className={cn(
            'min-w-0 shrink truncate text-sm font-medium text-chat-foreground',
            openAction && 'underline-offset-2 group-hover/open:underline'
          )}
        >
          {displayPath.name}
        </span>
        {displayPath.compactDir ? (
          <span
            className={cn(
              'min-w-0 truncate font-mono text-xs text-muted-foreground',
              displayPath.isDuplicate ? 'shrink' : 'shrink-[9999]'
            )}
          >
            {displayPath.compactDir}
          </span>
        ) : null}
        {file.deleted ? (
          <span className="shrink-0 rounded-full bg-destructive/15 px-1.5 py-0.5 text-2xs font-medium text-chat-diff-removed">
            {deletedLabel}
          </span>
        ) : openAction ? (
          <ArrowUpRight
            aria-hidden
            className="size-3 shrink-0 text-muted-foreground opacity-0 group-hover/open:text-chat-foreground group-hover/open:opacity-100 group-focus-visible/open:text-chat-foreground group-focus-visible/open:opacity-100"
          />
        ) : null}
      </span>
    </>
  )
  return (
    <div role="listitem">
      <div
        data-turn-diff-row={file.path}
        className="flex min-h-8 min-w-0 items-center gap-2 rounded-lg px-1 py-0.5 hover:bg-accent/20"
      >
        {openAction ? (
          <button
            type="button"
            data-turn-diff-col="open"
            onClick={openAction.onOpen}
            title={`${openAction.tooltip} — ${file.path}`}
            className={OPEN_BTN}
          >
            <span className="sr-only">{`${openAction.label}: `}</span>
            {identity}
          </button>
        ) : (
          <div
            aria-disabled="true"
            title={file.deleted ? `${file.path} (${deletedLabel})` : file.path}
            className="flex min-w-0 flex-1 cursor-default items-center gap-2 py-0.5"
          >
            {identity}
          </div>
        )}
        {hasCounts ? (
          <span id={descId} className="sr-only">
            {formatDiffLineCountsLabel(file.added, file.removed, t)}
          </span>
        ) : null}
        <button
          type="button"
          data-turn-diff-col="diff"
          aria-expanded={open}
          aria-controls={open ? patchId : undefined}
          aria-describedby={hasCounts ? descId : undefined}
          aria-label={diffLabel}
          onClick={() => onToggle(file, !open)}
          onPointerEnter={() => warmNativeChatDiffCard(file.path)}
          onFocus={() => warmNativeChatDiffCard(file.path)}
          className={cn(DIFF_BTN, open && 'bg-accent/40 text-chat-foreground')}
        >
          <TurnDiffCounts added={file.added} removed={file.removed} aligned={aligned} sr={false} />
          <ChevronRight aria-hidden className={cn('size-3.5 shrink-0', open && 'rotate-90')} />
        </button>
      </div>
      {open ? (
        <div id={patchId} data-turn-diff-patch={file.path} className="mb-1.5 mt-1 pl-0 sm:pl-6">
          {file.edits.map((edit) => {
            const patch = nativeChatTurnDiffEditFile(edit)
            return patch ? (
              <NativeChatDiffCard
                key={`${edit.target.messageId}:${edit.target.editKey}:${edit.fileIndex}`}
                file={patch}
                initialOpen
                compactHeader={file.edits.length === 1}
                displayPath={displayPath.fullRelative}
                disclosureKey={`turn-diff-card:${edit.target.messageId}:${edit.target.editKey}:${edit.fileIndex}`}
              />
            ) : null
          })}
        </div>
      ) : null}
    </div>
  )
}

export function NativeChatTurnDiffRollup({
  diff
}: {
  diff: NativeChatTurnDiff
}): React.JSX.Element | null {
  const t = useTranslate()
  const baseId = useId()
  const listRef = useRef<HTMLDivElement>(null)
  const worktreePath = useNativeChatFileOpen()?.worktreePath ?? null
  const { open: showAll, setOpen: setShowAll } = useNativeChatDisclosure(
    `turn-diff-files:${diff.files[0]?.edits[0]?.target.messageId}`,
    false
  )
  const { expanded, setManyOpen } = useTurnDiffExpandedSet(diff.files)
  const displayPaths = useMemo(
    () => computeTurnDiffDisplayPaths(diff.files, worktreePath),
    [diff.files, worktreePath]
  )
  const { visible, hiddenCount: remaining } = visibleWithOverflow(
    diff.files,
    showAll ? diff.files.length : NATIVE_CHAT_TURN_DIFF_SHOWN_FILES
  )
  const byPath = useMemo(() => new Map(visible.map((f) => [f.path, f])), [visible])
  const toggleOne = useCallback(
    (f: NativeChatTurnDiffFile, next: boolean) => setManyOpen([f], next),
    [setManyOpen]
  )
  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      const target = e.target instanceof HTMLElement ? e.target : null
      const list = listRef.current
      if (!target || !list) {
        return
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const row = target.closest<HTMLElement>('[data-turn-diff-row]')
        const col = target.closest<HTMLElement>('[data-turn-diff-col]')?.dataset.turnDiffCol
        const rows = row
          ? Array.from(list.querySelectorAll<HTMLElement>('[data-turn-diff-row]'))
          : []
        const idx = row ? rows.indexOf(row) : -1
        const step = e.key === 'ArrowDown' ? 1 : -1
        for (
          let i = idx + step;
          (col === 'open' || col === 'diff') && idx !== -1 && i >= 0 && i < rows.length;
          i += step
        ) {
          const btn = rows[i].querySelector<HTMLButtonElement>(
            `button[data-turn-diff-col="${col}"]`
          )
          if (btn) {
            e.preventDefault()
            btn.focus()
            btn.scrollIntoView({ block: 'nearest' })
            return
          }
        }
      } else if (e.key === 'Escape') {
        const path =
          target.closest<HTMLElement>('[data-turn-diff-patch]')?.dataset.turnDiffPatch ??
          target.closest<HTMLElement>('[data-turn-diff-row]')?.dataset.turnDiffRow
        const file = path && expanded.has(path) ? byPath.get(path) : undefined
        if (file) {
          e.preventDefault()
          setManyOpen([file], false)
          Array.from(list.querySelectorAll<HTMLElement>('[data-turn-diff-row]'))
            .find((el) => el.dataset.turnDiffRow === file.path)
            ?.querySelector<HTMLButtonElement>('button[data-turn-diff-col="diff"]')
            ?.focus()
        }
      }
    },
    [byPath, expanded, setManyOpen]
  )

  if (diff.files.length === 0) {
    return null
  }
  const allowBulk = diff.files.length >= 2 && diff.files.length <= NATIVE_CHAT_TURN_DIFF_SHOWN_FILES
  const allOpen = allowBulk && diff.files.every((f) => expanded.has(f.path))
  const aligned = visible.some((f) => f.added > 0) && visible.some((f) => f.removed > 0)
  const scrollable = showAll && diff.files.length > NATIVE_CHAT_TURN_DIFF_SHOWN_FILES
  return (
    <div
      className={cn(
        NATIVE_CHAT_HIDEABLE_CARD_CLASS,
        'native-chat-turn-diff-card flex flex-col gap-1.5 rounded-xl border border-chat-code-border bg-chat-code-surface px-1.5 py-2.5 text-chat-foreground'
      )}
    >
      <div className="flex min-w-0 items-start gap-2 px-1 pb-0.5">
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="min-w-0 truncate text-sm font-semibold text-chat-foreground">
            {t('components.native-chat.turnDiff.changedFiles', '{{count}} changed files', {
              count: diff.files.length,
              defaultValue_one: '{{count}} changed file'
            })}
          </span>
          <TurnDiffCounts added={diff.added} removed={diff.removed} />
          {diff.truncated ? (
            <span className="shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-2xs font-medium text-chat-foreground">
              {t('components.native-chat.turnDiff.partial', 'Partial diff')}
            </span>
          ) : null}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {allowBulk ? (
            <button
              type="button"
              onClick={() => {
                if (!allOpen) {
                  diff.files.forEach((f) => warmNativeChatDiffCard(f.path))
                }
                setManyOpen(diff.files, !allOpen)
              }}
              className={GHOST_BTN}
            >
              {allOpen
                ? t('components.native-chat.turnDiff.collapseAll', 'Collapse all')
                : t('components.native-chat.turnDiff.expandAll', 'Expand all')}
            </button>
          ) : null}
          <NativeChatCardHideButton
            inline
            updates={{ nativeChatTurnDiffSummary: false }}
            settingSectionId={NATIVE_CHAT_TURN_DIFF_SETTING_SECTION_ID}
            hiddenMessage={t(
              'components.native-chat.turnDiff.hidden',
              "Orca won't show turn diffs anymore"
            )}
          />
        </span>
      </div>
      <div
        ref={listRef}
        role="list"
        aria-label={t('components.native-chat.turnDiff.fileList', 'Changed files')}
        tabIndex={scrollable ? 0 : undefined}
        onKeyDown={onKeyDown}
        className={cn(
          'flex flex-col gap-0.5',
          scrollable && cn('max-h-72 overflow-y-auto pr-0.5 scrollbar-sleek', RING)
        )}
      >
        {visible.map((file, i) => (
          <TurnDiffFileRow
            key={file.path}
            file={file}
            displayPath={displayPaths[i]}
            open={expanded.has(file.path)}
            aligned={aligned}
            patchId={`${baseId}-patch-${i}`}
            onToggle={toggleOne}
          />
        ))}
      </div>
      {diff.files.length > NATIVE_CHAT_TURN_DIFF_SHOWN_FILES ? (
        <div className="px-1 pt-0.5">
          <button
            type="button"
            onClick={() => setShowAll(remaining > 0)}
            className={cn(GHOST_BTN, 'py-1 text-chat-foreground')}
          >
            {remaining > 0
              ? t('components.native-chat.turnDiff.showMoreFiles', 'Show {{count}} more', {
                  count: remaining
                })
              : t('components.native-chat.turnDiff.showFewer', 'Show fewer')}
          </button>
        </div>
      ) : null}
    </div>
  )
}
