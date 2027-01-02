import { createContext, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { changeScopeKey } from '../panel/change-scope'
import type { SourceControlPanelModel } from '../panel/use-panel-model'
import {
  getSubmoduleExpansionKey,
  isExpandableSubmoduleEntry,
  parseSubmoduleExpansionKey
} from './submodule-expansion'

export const SourceControlRevealContext = createContext<string | undefined>(undefined)

// Use the projected order, including files outside the virtual window. Submodule parents
// toggle expansion on click, whereas their visible children have their own diffs.
function* previewRows(model: SourceControlPanelModel) {
  for (const row of model.visibleSelectionEntries) {
    if (!isExpandableSubmoduleEntry(row.entry)) {
      yield row
    }
  }
  const commit = model.changeScope.kind === 'commit'
  if (
    model.collapsedSections.has(commit ? 'commit' : 'branch') ||
    (!commit && model.branchSummary?.status !== 'ready')
  ) {
    return
  }
  if (model.sourceControlViewMode === 'tree') {
    for (const node of model.visibleBranchTreeRows) {
      if (node.type === 'file') {
        yield { key: node.key, entry: node.entry }
      }
    }
  } else {
    for (const entry of model.filteredBranchEntries) {
      yield { key: `branch::${entry.path}`, entry }
    }
  }
}

function adjacentRow(model: SourceControlPanelModel, key: string, down: boolean) {
  const rows = previewRows(model)
  let previous
  for (const row of rows) {
    if (row.key === key) {
      // Finding an edge row still claims the key. A missing row must allow native scrolling.
      return { key, next: down ? rows.next().value : previous }
    }
    previous = row
  }
  return undefined
}

// External staging can move a file while its preview still refers to the old side.
// Check the full status so a hidden half of a partially staged file never looks like a move.
function movedRowKey(model: SourceControlPanelModel, key: string) {
  const source = parseSubmoduleExpansionKey(key)
  if (!source || model.repositoryHuge !== undefined) {
    return
  }
  const matches = model.entries.filter((entry) => entry.path === source.path)
  const [entry] = matches
  if (matches.length === 1 && entry.area !== source.area && !entry.submoduleRoot) {
    return getSubmoduleExpansionKey(entry)
  }
  return undefined
}

function plainEvent(event: MouseEvent | KeyboardEvent): boolean {
  return !(
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
}

export function useSourceControlFileNavigation(model: SourceControlPanelModel) {
  const { viewIdentity } = model
  const scopeKey = changeScopeKey(model.changeScope)
  const [anchor, setAnchor] = useState<{
    viewIdentity: string
    scopeKey: string
    key: string
    reveal: boolean
  }>()
  // The same path in another checkout or commit is a different selection.
  if (anchor && (anchor.viewIdentity !== viewIdentity || anchor.scopeKey !== scopeKey)) {
    setAnchor(undefined)
  }

  function onClick(event: MouseEvent<HTMLDivElement>): void {
    const target = event.target
    if (!(target instanceof Element) || !event.currentTarget.contains(target)) {
      return
    }
    const row = plainEvent(event)
      ? target.closest<HTMLElement>('[data-source-control-preview-key]')
      : null
    const key = row?.dataset.sourceControlPreviewKey
    setAnchor(key ? { viewIdentity, scopeKey, key, reveal: false } : undefined)
    if (key) {
      // Keep focus on the scroller: a windowed row can unmount as we move through the list.
      event.currentTarget.focus({ preventScroll: true })
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (
      event.target !== event.currentTarget ||
      !anchor ||
      (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') ||
      !plainEvent(event) ||
      isImeOwnedKeyboardEvent(event)
    ) {
      return
    }
    const down = event.key === 'ArrowDown'
    let move = adjacentRow(model, anchor.key, down)
    if (!move) {
      const moved = movedRowKey(model, anchor.key)
      if (moved) {
        move = adjacentRow(model, moved, down)
      }
    }
    if (!move) {
      // A refresh may temporarily omit the file. Let the list scroll until it returns.
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const { next } = move
    if (!next) {
      if (move.key !== anchor.key) {
        setAnchor({ viewIdentity, scopeKey, key: move.key, reveal: false })
      }
      return
    }
    if ('area' in next) {
      model.handleSelect(event, next.key, next.entry)
    } else if (model.changeScope.kind === 'commit') {
      model.openCommitFile(model.changeScope.commit, next.entry)
    } else {
      model.openCommittedDiff(next.entry)
    }
    const mounted = event.currentTarget.querySelector(
      `[data-source-control-preview-key="${CSS.escape(next.key)}"]`
    )
    mounted?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    setAnchor({ viewIdentity, scopeKey, key: next.key, reveal: !mounted })
  }

  return {
    listProps: { 'data-source-control-file-list': '', tabIndex: -1, onClick, onKeyDown },
    revealKey: anchor?.reveal ? anchor.key : undefined
  }
}
