import { createContext, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { SourceControlPanelModel } from '../panel/use-panel-model'
import { isExpandableSubmoduleEntry } from './submodule-expansion'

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
  let previous
  for (const row of previewRows(model)) {
    if (down && previous?.key === key) {
      return row
    }
    if (!down && row.key === key) {
      return previous
    }
    previous = row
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
  const anchor = useRef<string | undefined>(undefined)
  const [revealKey, setRevealKey] = useState<string>()

  function onClick(event: MouseEvent<HTMLDivElement>): void {
    const target = event.target
    if (!(target instanceof Element) || !event.currentTarget.contains(target)) {
      return
    }
    const row = plainEvent(event)
      ? target.closest<HTMLElement>('[data-source-control-preview-key]')
      : null
    anchor.current = row?.dataset.sourceControlPreviewKey
    setRevealKey(undefined)
    if (row) {
      // Keep focus on the scroller: a windowed row can unmount as we move through the list.
      event.currentTarget.focus({ preventScroll: true })
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (
      event.target !== event.currentTarget ||
      !anchor.current ||
      (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') ||
      !plainEvent(event) ||
      isImeOwnedKeyboardEvent(event)
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const next = adjacentRow(model, anchor.current, event.key === 'ArrowDown')
    if (!next) {
      return
    }
    anchor.current = next.key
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
    setRevealKey(mounted ? undefined : next.key)
  }

  return {
    listProps: { 'data-source-control-file-list': '', tabIndex: -1, onClick, onKeyDown },
    revealKey
  }
}
