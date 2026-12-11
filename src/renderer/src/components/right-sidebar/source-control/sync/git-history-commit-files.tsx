import { createElement, useMemo, useState } from 'react'
import type React from 'react'
import { STATUS_COLORS } from '../../../../lib/source-control/paths/git-path-decoration'
import { STATUS_LABELS } from '../../../../../../shared/git/status/git-status-labels'
import {
  toPermanentSourceControlRowOpenEvent,
  toSourceControlRowOpenEvent,
  type SourceControlRowOpenEvent
} from '../listing/split-open'
import { FileTypeIcon } from '@/components/icons/FileTypeIcon'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  buildSourceControlTree,
  compactSourceControlTree,
  flattenSourceControlTree,
  type SourceControlTreeFileNode
} from '../../../../../../shared/source-control/listing/source-control-tree'
import { SourceControlBranchTreeDirectoryRow } from '../listing/tree-directory-rows'
import {
  SOURCE_CONTROL_TREE_FILE_PADDING_PX,
  SOURCE_CONTROL_TREE_INDENT_PX
} from '../listing/row-layout'
import { formatGitHistoryTimestamp } from './git-history-format'
import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'

export type GitHistoryCommitFilesState =
  | { status: 'loading' }
  | { status: 'error'; error: string }
  | { status: 'ready'; entries: GitBranchChangeEntry[] }

function CommitFileRow({
  node: { entry, name, depth },
  onOpen
}: {
  node: SourceControlTreeFileNode<GitBranchChangeEntry, 'branch'>
  onOpen: (entry: GitBranchChangeEntry, event: SourceControlRowOpenEvent) => void
}): React.JSX.Element {
  const { status } = entry

  return (
    <button
      type="button"
      className="group flex w-full min-w-0 cursor-pointer items-center gap-1 py-1 pr-3 text-left text-xs transition-colors hover:bg-accent/40"
      style={{
        paddingLeft: depth * SOURCE_CONTROL_TREE_INDENT_PX + SOURCE_CONTROL_TREE_FILE_PADDING_PX
      }}
      title={entry.path}
      data-testid="git-history-commit-file"
      onClick={(event) => onOpen(entry, toSourceControlRowOpenEvent(event))}
      onDoubleClick={(event) => onOpen(entry, toPermanentSourceControlRowOpenEvent(event))}
    >
      {createElement(FileTypeIcon, {
        filePath: entry.path,
        className: 'size-3.5 shrink-0',
        style: { color: STATUS_COLORS[status] }
      })}
      <span className="min-w-0 flex-1 truncate text-left text-foreground" dir="rtl">
        <bdi>{name}</bdi>
      </span>
      <span className="shrink-0 font-mono text-2xs text-[color:var(--git-decoration-added)]">
        {entry.added !== undefined ? `+${entry.added}` : ''}
      </span>
      <span className="shrink-0 font-mono text-2xs text-[color:var(--git-decoration-deleted)]">
        {entry.removed !== undefined ? `−${entry.removed}` : ''}
      </span>
      <span
        className="w-4 shrink-0 text-center text-[10px] font-bold"
        style={{ color: STATUS_COLORS[status] }}
      >
        {STATUS_LABELS[status]}
      </span>
    </button>
  )
}

const getTreeRowKey = (node: { key: string }): string => node.key

function CommitFilesBody({
  state,
  scrollElement,
  onOpenFile
}: {
  state: GitHistoryCommitFilesState
  scrollElement: HTMLElement | null
  onOpenFile: (entry: GitBranchChangeEntry, event: SourceControlRowOpenEvent) => void
}): React.JSX.Element {
  const t = useTranslate()
  if (state.status === 'loading') {
    return <div className="h-6" />
  }

  if (state.status === 'error') {
    return (
      <div className="py-1 pl-9 pr-3 text-[11px] text-destructive wrap-anywhere">{state.error}</div>
    )
  }

  if (state.entries.length === 0) {
    return (
      <div className="py-1 pl-9 pr-3 text-[11px] text-muted-foreground">
        {t(
          'auto.components.right.sidebar.GitHistoryCommitFiles.b2c3d4e5f6',
          'No file changes in this commit'
        )}
      </div>
    )
  }

  return (
    <CommitFilesTree
      entries={state.entries}
      scrollElement={scrollElement}
      onOpenFile={onOpenFile}
    />
  )
}

function CommitFilesTree({
  entries,
  scrollElement,
  onOpenFile
}: {
  entries: GitBranchChangeEntry[]
  scrollElement: HTMLElement | null
  onOpenFile: (entry: GitBranchChangeEntry, event: SourceControlRowOpenEvent) => void
}): React.JSX.Element {
  const [focusedKey, setFocusedKey] = useState<string>()
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set())
  const roots = useMemo(
    () => compactSourceControlTree(buildSourceControlTree('branch', entries)),
    [entries]
  )
  const rows = useMemo(() => flattenSourceControlTree(roots, collapsedDirs), [roots, collapsedDirs])
  const toggle = (key: string): void =>
    setCollapsedDirs((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) {
        next.add(key)
      }
      return next
    })

  return (
    <VirtualizedList
      rows={rows}
      getRowKey={getTreeRowKey}
      renderRow={(node) => (
        <div key={node.key} onFocus={() => setFocusedKey(node.key)}>
          {node.type === 'directory' ? (
            <SourceControlBranchTreeDirectoryRow
              node={node}
              isCollapsed={collapsedDirs.has(node.key)}
              onToggle={() => toggle(node.key)}
            />
          ) : (
            <CommitFileRow node={node} onOpen={onOpenFile} />
          )}
        </div>
      )}
      scrollElement={scrollElement}
      activeRowKey={focusedKey}
      revealActiveRow={false}
    />
  )
}

export function GitHistoryCommitFiles({
  state,
  author,
  timestamp,
  scrollElement,
  onOpenFile
}: {
  state: GitHistoryCommitFilesState
  author?: string
  timestamp?: number
  scrollElement: HTMLElement | null
  onOpenFile: (entry: GitBranchChangeEntry, event: SourceControlRowOpenEvent) => void
}): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const meta = [author, formatGitHistoryTimestamp(timestamp, intlLocale)]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="border-l border-border/60 bg-muted/20">
      {meta && <div className="py-1 pl-9 pr-3 text-[11px] text-muted-foreground">{meta}</div>}
      <CommitFilesBody state={state} scrollElement={scrollElement} onOpenFile={onOpenFile} />
    </div>
  )
}
