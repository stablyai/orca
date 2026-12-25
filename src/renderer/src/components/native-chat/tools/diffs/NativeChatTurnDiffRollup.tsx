import { useContext, useId, useMemo, useRef, useSyncExternalStore, type KeyboardEvent } from 'react'
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { NATIVE_CHAT_TURN_DIFF_SETTING_SECTION_ID } from '../../../settings/chat/native-chat-turn-diff-setting-target'
import {
  DiffLineCounts,
  formatDiffLineCountsLabel
} from '../../../right-sidebar/source-control/listing/diff-line-counts'
import { NativeChatCompactDiffCard, NativeChatDiffCard } from './NativeChatDiffCard'
import { warmNativeChatDiffCard } from './native-chat-diff-card-body-preload'
import { useNativeChatChangedFileOpen } from '../../files/use-native-chat-changed-file-open'
import { useNativeChatFileOpen } from '../../links/actions/native-chat-link-click-context'
import { getRelativePathInsideRoot } from '@/lib/path'
import {
  NativeChatCardHideButton,
  NATIVE_CHAT_HIDEABLE_CARD_CLASS
} from '../../messages/disclosure/NativeChatCardHideButton'
import {
  NativeChatDisclosureContext,
  useNativeChatDisclosure,
  useNativeChatDisclosures,
  type NativeChatDisclosureStore
} from '../../messages/disclosure/native-chat-disclosure-store'
import { nativeChatEditFileBaseName } from '../../../../../../shared/native-chat/tools/native-chat-edit-model'
import { NATIVE_CHAT_TURN_DIFF_SHOWN_FILES } from '../../viewport/virtualization/native-chat-row-height-estimate'
import {
  nativeChatTurnDiffEditFile,
  type NativeChatTurnDiff,
  type NativeChatTurnDiffFile
} from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import { shownRowCount, visibleWithOverflow } from '../../../../../../shared/list-overflow'

export type TurnDiffDisplayPath = {
  name: string
  compactDir: string
  fullRelative: string
  isDuplicate: boolean
}

const SCRATCH_RE = /(?:^|\/)(chat-scratch|agent-session-attachments)\/[^/]+(?:\/(.*))?$/
const HOME_RE = /^(?:\/(?:Users|home)\/|[A-Za-z]:\/Users\/)/
const RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
const GHOST = `cursor-pointer rounded-md px-2 py-0.5 text-xs font-medium text-muted-foreground hover:bg-accent/40 hover:text-chat-foreground ${RING}`
const DIFF_CLS = `ml-auto inline-flex min-h-6.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-md pl-2 pr-1 text-muted-foreground hover:bg-accent/40 hover:text-chat-foreground ${RING}`
const OPEN_CLS = `group/open flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-0.5 text-left ${RING}`
const CARD_CLS = `${NATIVE_CHAT_HIDEABLE_CARD_CLASS} native-chat-turn-diff-card flex flex-col gap-1.5 rounded-xl border border-chat-code-border bg-chat-code-surface px-1.5 py-2.5 text-chat-foreground`
const ARROW_CLS =
  'size-3 shrink-0 text-muted-foreground opacity-0 group-hover/open:text-chat-foreground group-hover/open:opacity-100 group-focus-visible/open:text-chat-foreground group-focus-visible/open:opacity-100'
const NO_SUB = () => () => {}
const rowKey = (f: NativeChatTurnDiffFile) => `turn-diff:${f.edits[0]?.target.messageId}:${f.path}`

/** Single-pass labels for the visible slice: strips worktree/scratch prefixes with intact-dir fallback on collisions. */
export function computeTurnDiffDisplayPaths(
  files: readonly Pick<NativeChatTurnDiffFile, 'path'>[],
  worktreePath: string | null
): TurnDiffDisplayPath[] {
  const byName = new Map<string, number[]>()
  const meta: { fullDir: string; twoSeg: string }[] = []
  const out = files.map((file, i) => {
    const name = nativeChatEditFileBaseName(file.path)
    const group = byName.get(name) ?? []
    group.push(i)
    byName.set(name, group)
    const raw = getRelativePathInsideRoot(file.path, worktreePath) ?? file.path
    const rel = raw.replace(/\\/g, '/')
    const fullDir = rel.slice(0, Math.max(0, rel.length - name.length)).replace(/\/+$/, '')
    const scratch = fullDir.match(SCRATCH_RE)
    let dir = scratch ? (scratch[2] ? `${scratch[1]}/${scratch[2]}` : scratch[1]) : fullDir
    const segs = dir.split('/').filter(Boolean)
    const last2 = segs.slice(-2).join('/')
    const deep = segs.length > 2 && (scratch || !HOME_RE.test(dir) || segs.length > 3)
    const twoSeg = deep ? last2 : dir
    meta.push({ fullDir, twoSeg })
    return { name, compactDir: deep ? `…/${last2}` : dir, fullRelative: rel, isDuplicate: false }
  })
  for (const indices of byName.values()) {
    if (indices.length > 1) {
      const seen = new Map<string, number>()
      indices.forEach((i) => {
        out[i].isDuplicate = true
        out[i].compactDir = meta[i].twoSeg
        seen.set(meta[i].twoSeg, (seen.get(meta[i].twoSeg) ?? 0) + 1)
      })
      indices.forEach((i) => {
        if ((seen.get(meta[i].twoSeg) ?? 0) > 1) {
          out[i].compactDir = meta[i].fullDir
        }
      })
    }
  }
  return out
}

type PatchProps = { file: NativeChatTurnDiffFile; fullRelative: string; id: string }
type RowProps = { file: NativeChatTurnDiffFile; dp: TurnDiffDisplayPath; patchId: string }
type BodyProps = { diff: NativeChatTurnDiff; store: NativeChatDisclosureStore }

function TurnDiffFilePatches({ file, fullRelative, id }: PatchProps): React.JSX.Element {
  return (
    <div id={id} data-turn-diff-patch={file.path} className="mb-1.5 mt-1 pl-0 sm:pl-6">
      {file.edits.map((edit) => {
        const patch = nativeChatTurnDiffEditFile(edit)
        const key = `${edit.target.messageId}:${edit.target.editKey}:${edit.fileIndex}`
        if (!patch) {
          return null
        }
        return file.edits.length === 1 ? (
          <NativeChatCompactDiffCard key={key} file={patch} displayPath={fullRelative} />
        ) : (
          <NativeChatDiffCard
            key={key}
            file={patch}
            initialOpen
            disclosureKey={`turn-diff-card:${key}`}
          />
        )
      })}
    </div>
  )
}

function TurnDiffFileRow({ file, dp, patchId }: RowProps): React.JSX.Element {
  const t = useTranslate()
  const descId = useId()
  const diffRef = useRef<HTMLButtonElement>(null)
  const { open, setOpen } = useNativeChatDisclosure(rowKey(file), false)
  // Deleted by this turn: nothing to open, though counts and chevron still toggle the removal diff.
  const openAction = useNativeChatChangedFileOpen(file.path, !file.deleted)
  const delText = t('components.native-chat.turnDiff.deleted', 'Deleted')
  const diffLabel = open
    ? t('components.native-chat.turnDiff.hideDiff', 'Hide diff: {{path}}', { path: file.path })
    : t('components.native-chat.turnDiff.showDiff', 'Show diff: {{path}}', { path: file.path })
  const hasCounts = file.added > 0 || file.removed > 0
  const countText = hasCounts ? formatDiffLineCountsLabel(file.added, file.removed, t) : undefined
  const nameCls = cn(
    'min-w-0 shrink truncate text-sm font-medium text-chat-foreground',
    openAction && 'underline-offset-2 group-hover/open:underline'
  )
  const dirCls = `min-w-0 truncate font-mono text-xs text-muted-foreground ${dp.isDuplicate ? 'shrink' : 'shrink-[9999]'}`
  const inner = (
    <>
      <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
        <FileTypeIcon filePath={file.path} className="size-3.5 shrink-0" />
      </span>
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5 overflow-x-clip">
        <span className={nameCls}>{dp.name}</span>
        {dp.compactDir && <span className={dirCls}>{dp.compactDir}</span>}
        {file.deleted ? (
          <span className="shrink-0 rounded-full bg-destructive/15 px-1.5 py-0.5 text-2xs font-medium text-chat-diff-removed">
            {delText}
          </span>
        ) : (
          openAction && <ArrowUpRight aria-hidden className={ARROW_CLS} />
        )}
      </span>
    </>
  )
  const rowCls = 'flex min-h-8 min-w-0 items-center gap-2 rounded-lg px-1 py-0.5 hover:bg-accent/20'
  const inertCls = 'flex min-w-0 flex-1 cursor-default items-center gap-2 py-0.5'
  const openTitle = openAction ? `${openAction.tooltip} — ${file.path}` : undefined
  const inertTitle = file.deleted ? `${file.path} (${delText})` : file.path
  return (
    <div
      role="listitem"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault()
          e.stopPropagation()
          setOpen(false)
          diffRef.current?.focus()
        }
      }}
    >
      <div data-turn-diff-row={file.path} className={rowCls}>
        {openAction ? (
          <button
            type="button"
            data-turn-diff-col="open"
            onClick={openAction.onOpen}
            title={openTitle}
            className={OPEN_CLS}
          >
            <span className="sr-only">{`${openAction.label}: `}</span>
            {inner}
          </button>
        ) : (
          <div aria-disabled="true" title={inertTitle} className={inertCls}>
            {inner}
          </div>
        )}
        {countText && (
          <span id={descId} className="sr-only">
            {countText}
          </span>
        )}
        <button
          ref={diffRef}
          type="button"
          data-turn-diff-col="diff"
          aria-expanded={open}
          aria-controls={open ? patchId : undefined}
          aria-describedby={countText ? descId : undefined}
          aria-label={diffLabel}
          onClick={() => setOpen(!open)}
          onPointerEnter={() => warmNativeChatDiffCard(file.path)}
          onFocus={() => warmNativeChatDiffCard(file.path)}
          className={cn(DIFF_CLS, open && 'bg-accent/40 text-chat-foreground')}
        >
          <span className="font-mono font-medium">
            <DiffLineCounts added={file.added} removed={file.removed} size="sm" />
          </span>
          <ChevronRight aria-hidden className={cn('size-3.5 shrink-0', open && 'rotate-90')} />
        </button>
      </div>
      {open && <TurnDiffFilePatches id={patchId} file={file} fullRelative={dp.fullRelative} />}
    </div>
  )
}

function handleArrowKey(e: KeyboardEvent<HTMLDivElement>, list: HTMLDivElement | null): void {
  if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || !list) {
    return
  }
  const el = e.target instanceof HTMLElement ? e.target : null
  const row = el?.closest<HTMLElement>('[data-turn-diff-row]')
  const col = el?.closest<HTMLElement>('[data-turn-diff-col]')?.dataset.turnDiffCol
  const rows =
    row && (col === 'open' || col === 'diff')
      ? [...list.querySelectorAll<HTMLElement>('[data-turn-diff-row]')]
      : []
  const step = e.key === 'ArrowDown' ? 1 : -1
  for (let i = (row ? rows.indexOf(row) : -1) + step; row && i >= 0 && i < rows.length; i += step) {
    const btn = rows[i].querySelector<HTMLButtonElement>(`button[data-turn-diff-col="${col}"]`)
    if (btn) {
      e.preventDefault()
      btn.focus()
      btn.scrollIntoView({ block: 'nearest' })
      return
    }
  }
}

function TurnDiffRollupBody({ diff, store }: BodyProps): React.JSX.Element {
  const t = useTranslate()
  const baseId = useId()
  const listRef = useRef<HTMLDivElement>(null)
  const worktreePath = useNativeChatFileOpen()?.worktreePath ?? null
  const { open: showAll, setOpen: setShowAll } = useNativeChatDisclosure(
    `turn-diff-files:${diff.files[0]?.edits[0]?.target.messageId}`,
    false
  )
  const limit = NATIVE_CHAT_TURN_DIFF_SHOWN_FILES
  const view = useMemo(() => {
    const slice = visibleWithOverflow(diff.files, showAll ? diff.files.length : limit)
    return { ...slice, paths: computeTurnDiffDisplayPaths(slice.visible, worktreePath) }
  }, [diff.files, limit, showAll, worktreePath])
  const allowBulk = diff.files.length >= 2 && diff.files.length <= limit
  const allOpen = useSyncExternalStore(
    allowBulk && store.subscribe ? store.subscribe : NO_SUB,
    () => allowBulk && diff.files.every((f) => Boolean(store.read(rowKey(f)))),
    () => false
  )
  const canOverflow = shownRowCount(diff.files.length, limit) < diff.files.length
  const scrollable = showAll && canOverflow
  const hideButton = (
    <NativeChatCardHideButton
      inline
      updates={{ nativeChatTurnDiffSummary: false }}
      settingSectionId={NATIVE_CHAT_TURN_DIFF_SETTING_SECTION_ID}
      hiddenMessage={t(
        'components.native-chat.turnDiff.hidden',
        "Orca won't show turn diffs anymore"
      )}
    />
  )
  const onBulk = () => {
    diff.files.forEach((f) => {
      if (!allOpen) {
        warmNativeChatDiffCard(f.path)
      }
      store.write(rowKey(f), !allOpen)
    })
  }
  const bulkLabel = allOpen
    ? t('components.native-chat.turnDiff.collapseAll', 'Collapse all')
    : t('components.native-chat.turnDiff.expandAll', 'Expand all')
  const moreLabel =
    view.hiddenCount > 0
      ? t('components.native-chat.turnDiff.showMoreFiles', 'Show {{count}} more', {
          count: view.hiddenCount
        })
      : t('components.native-chat.turnDiff.showFewer', 'Show fewer')
  return (
    <div className={CARD_CLS}>
      <div className="flex min-w-0 items-start gap-2 px-1 pb-0.5">
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="min-w-0 truncate text-sm font-semibold text-chat-foreground">
            {t('components.native-chat.turnDiff.changedFiles', '{{count}} changed files', {
              count: diff.files.length,
              defaultValue_one: '{{count}} changed file'
            })}
          </span>
          <span className="font-mono font-medium">
            <DiffLineCounts added={diff.added} removed={diff.removed} size="sm" />
          </span>
          {diff.truncated && (
            <span className="shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-2xs font-medium text-chat-foreground">
              {t('components.native-chat.turnDiff.partial', 'Partial diff')}
            </span>
          )}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {allowBulk && (
            <button type="button" onClick={onBulk} className={GHOST}>
              {bulkLabel}
            </button>
          )}
          {hideButton}
        </span>
      </div>
      <div
        ref={listRef}
        role="list"
        aria-label={t('components.native-chat.turnDiff.fileList', 'Changed files')}
        tabIndex={scrollable ? 0 : undefined}
        onKeyDown={(e) => handleArrowKey(e, listRef.current)}
        className={cn(
          'flex flex-col gap-0.5',
          scrollable && `max-h-72 overflow-y-auto pr-0.5 scrollbar-sleek ${RING}`
        )}
      >
        {view.visible.map((file, i) => (
          <TurnDiffFileRow
            key={file.path}
            file={file}
            dp={view.paths[i]}
            patchId={`${baseId}-patch-${i}`}
          />
        ))}
      </div>
      {canOverflow && (
        <div className="px-1 pt-0.5">
          <button
            type="button"
            onClick={() => setShowAll(view.hiddenCount > 0)}
            className={`${GHOST} py-1 text-chat-foreground`}
          >
            {moreLabel}
          </button>
        </div>
      )}
    </div>
  )
}

function StandaloneRollup({ diff }: { diff: NativeChatTurnDiff }) {
  const store = useNativeChatDisclosures()
  return (
    <NativeChatDisclosureContext value={store}>
      <TurnDiffRollupBody diff={diff} store={store} />
    </NativeChatDisclosureContext>
  )
}

export function NativeChatTurnDiffRollup({ diff }: { diff: NativeChatTurnDiff }) {
  const store = useContext(NativeChatDisclosureContext)
  if (diff.files.length === 0) {
    return null
  }
  return store ? <TurnDiffRollupBody diff={diff} store={store} /> : <StandaloneRollup diff={diff} />
}
