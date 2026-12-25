import type { ReactNode } from 'react'
import { ChevronsDown, ChevronsUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

type FilterFolder = { readonly id: string; readonly name: string }

/** The always-present bar above the list while a filter is on: one line per source — the global
 *  running filter and each per-folder one — with its own clear button, then a total Clear filters
 *  button that clears everything at once. The empty note shows when nothing matches. */
export function FolderFilterBar({
  global,
  folders,
  empty,
  onClearGlobal,
  onClearFolder,
  onClearAll
}: {
  global: boolean
  folders: readonly FilterFolder[]
  empty: boolean
  onClearGlobal: () => void
  onClearFolder: (id: string) => void
  onClearAll: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      data-bot-folder-filter-bar=""
      className="flex shrink-0 flex-col gap-y-0.5 px-3 py-1 text-xs text-muted-foreground"
    >
      {global && (
        <div className="flex min-w-0 items-center gap-x-2">
          <span className="min-w-0 break-words" data-bot-filter-scope="global">
            {t('bots.folders.filterScopeRunningAll', 'Only "Running" (all folders)')}
          </span>
          <Button
            type="button"
            variant="link"
            size="inlineText"
            aria-label={t('bots.items.filter.clearGlobal', 'Clear filters · global filter')}
            onClick={onClearGlobal}
          >
            {t('bots.items.filter.clearAll', 'Clear filters')}
          </Button>
        </div>
      )}
      {folders.map((folder) => (
        <div key={folder.id} className="flex min-w-0 items-center gap-x-2">
          <span className="min-w-0 break-words" data-bot-filter-scope={folder.id}>
            {t('bots.folders.filterScopeFolder', 'Only "Running" · {{name}}', {
              name: folder.name
            })}
          </span>
          <Button
            type="button"
            variant="link"
            size="inlineText"
            aria-label={`${t('bots.items.filter.clearFolder', 'Clear filters · folder filter')}: ${folder.name}`}
            onClick={() => onClearFolder(folder.id)}
          >
            {t('bots.items.filter.clearAll', 'Clear filters')}
          </Button>
        </div>
      ))}
      {empty && (
        <span className="min-w-0 break-words" data-bot-filter-empty="">
          {t('bots.options.noneMatch', 'No bots match these filters.')}
        </span>
      )}
      <div className="flex">
        <Button
          type="button"
          variant="link"
          size="inlineText"
          data-bot-clear-filters=""
          onClick={onClearAll}
        >
          {t('bots.items.filter.clearAll', 'Clear filters')}
        </Button>
      </div>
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
