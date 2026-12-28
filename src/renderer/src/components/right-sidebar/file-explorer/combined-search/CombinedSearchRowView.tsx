import React from 'react'
import { Search } from 'lucide-react'
import { basename, dirname } from '@/lib/path'
import { cn } from '@/lib/class-names'
import { FileTypeIcon, FolderIcon } from '@/components/icons/FileTypeIcon'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { getScreenSubmitModifierLabel } from '@/lib/keyboard/screen-submit-shortcut'
import { normalizeSearchFileMatchCount } from '../../../../../../shared/file-search/search-match-count'
import { getSearchMatchPreviewParts } from '../content-search/search-match-preview'
import { FileExplorerRowContextMenu } from '../panel/file-explorer-row-context-menu'
import { isFileExplorerSecondaryClick } from '../selection/file-explorer-selection'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import type { NameMatchRowActions } from './use-name-match-row-actions'
import type { NameMatch } from './name-match-results'
import { HighlightedName } from './HighlightedName'
import { CopyPathMenu } from './combined-search-row-parts'
import { formatScopeHeadingPath, getFileLineNumberDigits } from './combined-search-row-format'
import { formatFileOptionAriaLabel } from './combined-search-announcement'
import { getCombinedSearchOptionId, type CombinedSearchRow } from './combined-search-rows'

export type ActivateRow = (index: number, permanent: boolean) => void
export type ToNode = (match: NameMatch) => TreeNode | null
const noop = (): void => {}

function optionClassName(active: boolean): string {
  return cn(
    'flex w-full cursor-default items-center rounded-sm px-2 text-xs',
    // Light accent nearly matches the sidebar, so the keyboard row mixes in foreground there.
    active
      ? 'bg-foreground/10 text-foreground dark:bg-accent dark:text-accent-foreground'
      : 'hover:bg-foreground/5 dark:hover:bg-accent/50'
  )
}

/** Left mouse would move focus out of the field; opening hands focus to the editor instead. */
function keepFieldFocus(event: React.MouseEvent): void {
  if (event.button === 0) {
    event.preventDefault()
  }
}

export const CombinedSearchRowView = React.memo(function CombinedSearchRowView({
  row,
  index,
  active,
  onActivate,
  scopeLabel,
  query,
  rowActions,
  toNode,
  workspaceId,
  onFocusLost
}: {
  row: CombinedSearchRow
  index: number
  active: boolean
  onActivate: ActivateRow
  scopeLabel?: string
  query: string
  rowActions: NameMatchRowActions
  toNode: ToNode
  workspaceId: string | null
  onFocusLost: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const copyPathLabel = t('auto.components.right.sidebar.SearchResultItems.3596b9668d', 'Copy Path')
  const activateIfPrimary = (event: React.MouseEvent<HTMLElement>, permanent: boolean): void => {
    if (
      event.currentTarget.getAttribute('data-state') !== 'open' &&
      !isFileExplorerSecondaryClick(event)
    ) {
      onActivate(index, permanent)
    }
  }
  const optionProps = {
    id: getCombinedSearchOptionId(index),
    role: 'option' as const,
    'aria-selected': active,
    onMouseDown: keepFieldFocus,
    onClick: (event: React.MouseEvent<HTMLElement>) => activateIfPrimary(event, false)
  }
  switch (row.type) {
    case 'section': {
      const scopedHeading = (path: string): string =>
        row.section === 'folders'
          ? t('fileExplorer.combinedSearch.foldersIn', 'Folders in {{path}}', { path })
          : t('fileExplorer.combinedSearch.filesIn', 'Files in {{path}}', { path })
      const heading =
        row.section === 'text'
          ? scopeLabel
            ? t('fileExplorer.combinedSearch.textInWorkspace', 'Text in workspace')
            : t('fileExplorer.combinedSearch.text', 'Text')
          : scopeLabel
            ? scopedHeading(formatScopeHeadingPath(scopeLabel))
            : row.section === 'folders'
              ? t('fileExplorer.combinedSearch.folders', 'Folders')
              : t('fileExplorer.combinedSearch.files', 'Files')
      const fullHeading =
        row.section !== 'text' && scopeLabel ? scopedHeading(scopeLabel) : undefined
      return (
        <div
          role="presentation"
          className={cn(
            'flex h-6 select-none items-center justify-between gap-2 px-2 text-2xs font-medium text-muted-foreground',
            row.section === 'text' && index > 0 && 'mt-1.5'
          )}
        >
          <span className="min-w-0 truncate" title={fullHeading}>
            {heading}
          </span>
          <span className="shrink-0 tabular-nums">{row.count}</span>
        </div>
      )
    }
    case 'name': {
      const node = toNode(row.match)
      const content = (
        <div
          {...optionProps}
          title={row.match.relativePath}
          className={cn(optionClassName(active), 'h-6 gap-1.5')}
          draggable={node !== null}
          // preventDefault here would also cancel the drag, so let focus go and hand it back.
          onMouseDown={node ? (event) => event.button === 0 && onFocusLost() : keepFieldFocus}
          onDragStart={node ? (event) => rowActions.dragStart(event, node, workspaceId) : undefined}
          onDoubleClick={(event) => activateIfPrimary(event, true)}
        >
          <FileTypeIcon
            filePath={row.match.relativePath}
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span
            className={cn(
              'min-w-0 shrink truncate',
              row.match.ignored ? 'pr-0.5 italic text-muted-foreground' : 'text-foreground'
            )}
          >
            <HighlightedName name={row.match.name} query={query} />
          </span>
          {row.match.dir ? (
            <span className="min-w-0 flex-1 basis-0 truncate text-2xs text-muted-foreground">
              {row.match.dir}
            </span>
          ) : null}
        </div>
      )
      if (!node) {
        return content
      }
      return (
        <ContextMenu onOpenChange={(open) => !open && onFocusLost()}>
          <ContextMenuTrigger asChild>{content}</ContextMenuTrigger>
          <FileExplorerRowContextMenu
            node={node}
            isExpanded={false}
            deleteShortcutLabel={rowActions.deleteShortcutLabel}
            connectionId={rowActions.connectionId}
            runtimeDownloadContext={rowActions.runtimeDownloadContext}
            canCollapseFolderSubtree={false}
            targetDir={dirname(node.path)}
            targetDepth={node.depth}
            selectionSize={1}
            onViewFile={() => rowActions.open(node, false)}
            onCopyPaths={(pathKind) => rowActions.copyPaths(node, pathKind)}
            onStartNew={rowActions.startNew}
            onStartRename={rowActions.startRename}
            onDuplicate={rowActions.duplicate}
            onAddFolderAsProject={noop}
            canAddAsProject={false}
            onOpenInTerminal={noop}
            onRequestDelete={() => rowActions.requestDelete(node)}
            onCollapseFolderSubtree={noop}
            onFindInFolder={noop}
          />
        </ContextMenu>
      )
    }
    case 'folder':
      return (
        <CopyPathMenu
          copyValue={row.match.relativePath}
          label={copyPathLabel}
          onClosed={onFocusLost}
        >
          <div
            {...optionProps}
            title={row.match.relativePath}
            className={cn(optionClassName(active), 'h-6 gap-1.5')}
            data-combined-search-folder=""
          >
            <FolderIcon
              folderPath={row.match.name}
              open={false}
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span
              className={cn(
                'min-w-0 shrink truncate',
                row.match.ignored ? 'pr-0.5 italic text-muted-foreground' : 'text-foreground'
              )}
            >
              <HighlightedName name={row.match.name} query={query} />
            </span>
            {row.match.dir ? (
              <span className="min-w-0 flex-1 basis-0 truncate text-2xs text-muted-foreground">
                {row.match.dir}
              </span>
            ) : null}
          </div>
        </CopyPathMenu>
      )
    case 'show-all':
      return (
        <div
          {...optionProps}
          className={cn(
            optionClassName(active),
            'h-6',
            !active && 'text-muted-foreground hover:text-foreground'
          )}
        >
          {t('fileExplorer.combinedSearch.showAll', 'Show all {{count}}', { count: row.total })}
        </div>
      )
    case 'error':
      // The live region already announces text outcomes.
      return row.muted ? (
        <div
          role={row.section === 'files' ? 'status' : undefined}
          className="flex h-6 items-center px-2 text-xs text-muted-foreground"
        >
          <span className="min-w-0 truncate" title={row.message}>
            {row.message}
          </span>
        </div>
      ) : (
        <div
          role={row.section === 'files' ? 'alert' : undefined}
          className="flex h-6 items-center px-2 text-xs text-destructive"
        >
          <span className="min-w-0 truncate" title={row.message}>
            {t('fileExplorer.combinedSearch.searchFailed', 'Search failed')}
          </span>
        </div>
      )
    case 'refine':
      return (
        <div
          role={row.section === 'files' ? 'status' : undefined}
          className="flex h-6 items-center px-2 text-xs text-muted-foreground"
        >
          {t('fileExplorer.combinedSearch.refine', 'Too many matches')}
        </div>
      )
    case 'no-results':
      return (
        <div className="flex h-6 items-center px-2 text-xs text-muted-foreground">
          {t('fileExplorer.combinedSearch.noResults', 'No results')}
        </div>
      )
    case 'empty':
      return (
        <div
          role={row.section === 'files' ? 'status' : undefined}
          className="flex h-6 items-center px-2 text-xs text-muted-foreground"
          data-combined-search-empty={row.section}
        >
          {row.section === 'files'
            ? t('fileExplorer.combinedSearch.noFiles', 'No files')
            : t('fileExplorer.combinedSearch.noMatches', 'No matches')}
        </div>
      )
    case 'search-text': {
      const modifier = getScreenSubmitModifierLabel()
      const isMac = modifier === '⌘'
      return (
        <div
          {...optionProps}
          className={cn(optionClassName(active), 'h-6 gap-1.5')}
          onContextMenu={(event) => event.preventDefault()}
          data-combined-search-search-text=""
          aria-keyshortcuts={isMac ? 'Meta+Enter' : 'Control+Enter'}
        >
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-foreground" data-combined-search-label="">
            {t('fileExplorer.combinedSearch.searchTextFor', 'Search text for "{{query}}"', {
              query
            })}
          </span>
          <span
            aria-hidden="true"
            className="shrink-0 text-2xs text-muted-foreground"
            data-combined-search-shortcut-hint=""
          >
            {modifier}
            {isMac ? '↵' : '+↵'}
          </span>
        </div>
      )
    }
    case 'text-pending':
      // Takes the Search text row's slot: the label starts at the same x, at the same height.
      return (
        <div
          className="flex h-6 w-full items-center gap-1.5 rounded-sm px-2 text-xs text-muted-foreground"
          data-combined-search-text-pending=""
        >
          <span aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate" data-combined-search-label="">
            {t('fileExplorer.combinedSearch.searching', 'Searching…')}
          </span>
        </div>
      )
    case 'file': {
      const fileName = basename(row.fileResult.relativePath)
      const parentDir = dirname(row.fileResult.relativePath)
      const folder = parentDir === '.' ? '' : parentDir
      const matchCount = normalizeSearchFileMatchCount(row.fileResult)
      const fileAriaLabel = formatFileOptionAriaLabel(t, {
        name: fileName,
        folder,
        count: matchCount,
        collapsed: row.collapsed
      })
      return (
        <div className="pt-1">
          <CopyPathMenu copyValue={row.fileResult.relativePath} label={copyPathLabel}>
            <div
              {...optionProps}
              aria-label={fileAriaLabel}
              title={row.fileResult.relativePath}
              className={cn(optionClassName(active), 'h-6 gap-1.5')}
            >
              <FileTypeIcon
                filePath={row.fileResult.relativePath}
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 shrink truncate text-foreground">{fileName}</span>
              <span className="min-w-0 flex-1 basis-0 truncate text-2xs text-muted-foreground">
                {folder}
              </span>
              <span className="shrink-0 pl-1.5 text-2xs tabular-nums text-muted-foreground">
                {matchCount}
              </span>
            </div>
          </CopyPathMenu>
        </div>
      )
    }
    case 'match': {
      const parts = getSearchMatchPreviewParts(row.match)
      const lineDigits = getFileLineNumberDigits(row.fileResult)
      const preview = `${parts.before}${parts.match}${parts.after}`.trim()
      const matchAriaLabel = t(
        'fileExplorer.combinedSearch.matchOption',
        'Line {{line}}: {{preview}}',
        {
          line: row.match.line,
          preview
        }
      )
      return (
        <CopyPathMenu
          copyValue={`${row.fileResult.relativePath}#L${row.match.line}`}
          label={t('auto.components.right.sidebar.SearchResultItems.cc06595a3b', 'Copy Line Path')}
        >
          <div
            {...optionProps}
            aria-label={matchAriaLabel}
            className={cn(optionClassName(active), 'h-5 gap-1 pl-7')}
            title={`${row.fileResult.relativePath}:${row.match.line}`}
          >
            <span
              className="shrink-0 text-right text-2xs tabular-nums text-muted-foreground"
              style={{ minWidth: `${lineDigits}ch` }}
            >
              {row.match.line}
            </span>
            <span className="flex min-w-0 flex-1 items-baseline overflow-hidden whitespace-pre">
              <span className="shrink-0 whitespace-pre text-muted-foreground">{parts.before}</span>
              {parts.match ? (
                <span className="max-w-full shrink-0 truncate rounded-[2px] bg-annotation-highlight/30 px-0 text-foreground">
                  {parts.match}
                </span>
              ) : null}
              <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-pre text-muted-foreground">
                {parts.after}
              </span>
            </span>
          </div>
        </CopyPathMenu>
      )
    }
  }
})
