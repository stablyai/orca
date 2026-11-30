import type React from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'
import type { GitHistoryItem } from '../../../../../../shared/git/history/git-history-types'
import type { SourceControlChangeScope } from './change-scope'

export type CommitStepDirection = 'older' | 'newer'

type CommitScope = Extract<SourceControlChangeScope, { kind: 'commit' }>

/** Whether the picked commit is in the loaded page, so its neighbours are known. */
export function pickedCommitInPage(
  scope: SourceControlChangeScope,
  commits: readonly GitHistoryItem[]
): boolean {
  return scope.kind === 'commit' && commits.some((commit) => commit.id === scope.commit.id)
}

/** The picked commit's neighbour in the loaded page's newest-first order, keeping the pick's page. */
export function adjacentCommitScope(
  scope: SourceControlChangeScope,
  commits: readonly GitHistoryItem[],
  direction: CommitStepDirection
): CommitScope | null {
  if (scope.kind !== 'commit') {
    return null
  }
  const index = commits.findIndex((commit) => commit.id === scope.commit.id)
  if (index === -1) {
    return null
  }
  const neighbor = direction === 'older' ? commits[index + 1] : commits[index - 1]
  return neighbor ? { ...scope, commit: neighbor } : null
}

/** Steps the picked commit on the platform's primary modifier plus shift and an arrow key. */
export function handleCommitStepShortcut(
  event: React.KeyboardEvent<HTMLElement>,
  scope: SourceControlChangeScope,
  commits: readonly GitHistoryItem[],
  onScopeChange: (scope: SourceControlChangeScope) => void
): boolean {
  if (scope.kind !== 'commit' || !event.shiftKey || event.altKey || event.defaultPrevented) {
    return false
  }
  const isMac = getShortcutPlatform() === 'darwin'
  const primary = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  if (!primary || event.nativeEvent.isComposing || isEditableTarget(event.target)) {
    return false
  }
  const direction =
    event.key === 'ArrowLeft' ? 'older' : event.key === 'ArrowRight' ? 'newer' : null
  if (!direction) {
    return false
  }
  const next = adjacentCommitScope(scope, commits, direction)
  if (!next) {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  onScopeChange(next)
  return true
}

/** The chord the step buttons show, e.g. "⌘⇧←" on macOS. */
export function commitStepShortcutLabel(direction: CommitStepDirection): string {
  const platform = getShortcutPlatform() === 'darwin' ? '⌘⇧' : 'Ctrl+Shift+'
  return direction === 'older' ? `${platform}←` : `${platform}→`
}

/** The chord in the aria-keyshortcuts form, e.g. "Meta+Shift+ArrowLeft". */
export function commitStepShortcutKey(direction: CommitStepDirection): string {
  const platform = getShortcutPlatform() === 'darwin' ? 'Meta' : 'Control'
  return direction === 'older' ? `${platform}+Shift+ArrowLeft` : `${platform}+Shift+ArrowRight`
}
