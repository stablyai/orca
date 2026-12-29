import React from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'

// Spoken form of "+12 -3", which screen readers otherwise read as "plus 12 minus 3".
// Use raw digits; some screen-reader locales split grouped numbers into separate values.
export function formatDiffLineCountsLabel(added: number, removed: number, t: Translate): string {
  const hasAdded = added > 0
  const hasRemoved = removed > 0
  if (!hasAdded && !hasRemoved) {
    return ''
  }
  const additions = hasAdded
    ? t(
        'auto.components.right.sidebar.source.control.branch.line.total.chip.additions',
        '{{count}} additions',
        { count: added, defaultValue_one: '{{count}} addition' }
      )
    : ''
  const deletions = hasRemoved
    ? t(
        'auto.components.right.sidebar.source.control.branch.line.total.chip.deletions',
        '{{count}} deletions',
        { count: removed, defaultValue_one: '{{count}} deletion' }
      )
    : ''
  if (hasAdded && hasRemoved) {
    return t(
      'auto.components.right.sidebar.source.control.branch.line.total.chip.countsJoin',
      '{{value0}}, {{value1}}',
      { value0: additions, value1: deletions }
    )
  }
  return additions || deletions
}

export function DiffLineCounts({
  added,
  removed,
  size = 'xs'
}: {
  added?: number
  removed?: number
  size?: 'xs' | 'sm'
}): React.JSX.Element | null {
  const t = useTranslate()
  const addedCount = typeof added === 'number' && added > 0 ? added : 0
  const removedCount = typeof removed === 'number' && removed > 0 ? removed : 0
  if (addedCount === 0 && removedCount === 0) {
    return null
  }
  return (
    <span className={cn('shrink-0 tabular-nums', size === 'sm' ? 'text-xs' : 'text-[10px]')}>
      <span aria-hidden="true">
        {addedCount > 0 && (
          <span style={{ color: 'var(--git-decoration-added)' }}>+{addedCount}</span>
        )}
        {addedCount > 0 && removedCount > 0 && <span> </span>}
        {removedCount > 0 && (
          <span style={{ color: 'var(--git-decoration-deleted)' }}>-{removedCount}</span>
        )}
      </span>
      <span className="sr-only">{formatDiffLineCountsLabel(addedCount, removedCount, t)}</span>
    </span>
  )
}
