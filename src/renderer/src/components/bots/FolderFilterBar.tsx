import type { ReactNode } from 'react'
import { ChevronsDown, ChevronsUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** The empty-state row, shown only when a filter is on and nothing in the whole list matches
 *  (S-EMPTY-1 / S-EXIT-5): the no-match note and, on the same line to its right, the Exit filter
 *  link button that clears every filter and returns to N. There is no standing bar while a filter
 *  has hits (S-EXIT-6): the pressed badges themselves are the exit (S-EXIT-1 / S-EXIT-3). */
export function FolderFilterBar({
  empty,
  onClearAll
}: {
  /** True when no row at all is visible; false only when loose bot rows show with no pressed
   *  folder badge on screen (G with no folder row left) — the exit then stands without the note. */
  empty: boolean
  onClearAll: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const exitFilter = t('bots.folders.exitFilter', 'Exit filter')
  return (
    <div
      data-bot-folder-filter-bar=""
      className="flex shrink-0 items-start gap-x-2 px-3 py-1 text-xs text-muted-foreground"
    >
      {empty && (
        <span className="min-w-0 break-words" data-bot-filter-empty="">
          {t('bots.options.noneMatch', 'No bots match these filters.')}
        </span>
      )}
      <Button
        type="button"
        variant="link"
        size="inlineText"
        className="shrink-0"
        aria-label={exitFilter}
        data-bot-exit-filter=""
        onClick={onClearAll}
      >
        {exitFilter}
      </Button>
    </div>
  )
}

/** One of the Bots header's two always-shown folder-fold icon actions (S-COL-1: pure icon, never
 *  disabled, no aria-pressed / aria-expanded; clicking is idempotent when nothing can change). */
function FoldAllFoldersButton({
  onFold,
  label,
  icon,
  marker
}: {
  onFold: () => void
  label: string
  icon: ReactNode
  marker: 'expand' | 'collapse'
}): React.JSX.Element {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className="shrink-0"
      aria-label={label}
      title={label}
      data-bot-fold-all={marker}
      onClick={onFold}
    >
      {icon}
    </Button>
  )
}

/** 全部展开: opens every folder the list currently shows (folder level only, R22). */
export function ExpandAllFoldersButton({
  onExpand,
  label
}: {
  onExpand: () => void
  label: string
}): React.JSX.Element {
  return (
    <FoldAllFoldersButton
      onFold={onExpand}
      label={label}
      icon={<ChevronsDown className="size-3.5" />}
      marker="expand"
    />
  )
}

/** 全部收起: folds every folder the list currently shows and every bot's chats. */
export function CollapseAllFoldersButton({
  onCollapse,
  label
}: {
  onCollapse: () => void
  label: string
}): React.JSX.Element {
  return (
    <FoldAllFoldersButton
      onFold={onCollapse}
      label={label}
      icon={<ChevronsUp className="size-3.5" />}
      marker="collapse"
    />
  )
}
