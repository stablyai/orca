import React from 'react'
import { X } from 'lucide-react'
import { filterAuthorsValue, filterLabelsValue } from '@/components/github/pr-filter-value-summary'
import {
  filterDraftLabel,
  filterStateLabel,
  type PRFilterChange
} from '@/components/github/PRFilterSections'
import type { ParsedTaskQuery } from '../../../../shared/work-items/task-query'
import { useTranslate, type Translate } from '@/i18n/use-translate'

function ActivePill({
  label,
  value,
  onClear
}: {
  label: string
  value: string
  onClear: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="inline-flex h-6 items-center gap-1 rounded-full border border-border/60 bg-muted/50 pl-2 pr-1 text-[11px] text-foreground">
      <span className="text-muted-foreground">{label}:</span>
      <span className="max-w-[160px] truncate font-medium">{value}</span>
      <button
        type="button"
        aria-label={t(
          'auto.components.github.PRFilterDropdowns.8a2ffbf9b3',
          'Remove {{value0}} filter',
          { value0: label }
        )}
        onClick={onClear}
        className="rounded-full p-0.5 text-muted-foreground transition hover:bg-muted hover:text-foreground"
      >
        <X className="size-3" />
      </button>
    </span>
  )
}

export type FilterPill = {
  key: string
  label: string
  value: string | null
  reset: PRFilterChange
}

export function getReviewer(query: ParsedTaskQuery): PRFilterChange['reviewer'] {
  if (query.reviewedBy) {
    return { kind: 'reviewed-by', login: query.reviewedBy }
  }
  return query.reviewRequested ? { kind: 'requested', login: query.reviewRequested } : null
}

function sameValues(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value) => right.includes(value))
}

export function getPRFilterPills(
  parsed: ParsedTaskQuery,
  base: ParsedTaskQuery,
  t: Translate
): FilterPill[] {
  const pills: FilterPill[] = []
  const state = parsed.state ?? 'all'
  const baseState = base.state ?? 'all'
  const reviewer = getReviewer(parsed)
  const baseReviewer = getReviewer(base)
  const stateLabel =
    state === 'all'
      ? t('auto.components.github.PRFilterDropdowns.anyState', 'Any')
      : filterStateLabel(state, t)
  if (state !== baseState || parsed.draft !== base.draft) {
    pills.push({
      key: 'status',
      label: t('auto.components.github.PRFilterDropdowns.13b3ac0a84', 'Status'),
      value: parsed.draft ? `${stateLabel} · ${filterDraftLabel(t)}` : stateLabel,
      reset: { state: baseState, draft: base.draft }
    })
  }
  if (!sameValues(parsed.authors, base.authors)) {
    pills.push({
      key: 'author',
      label: t('auto.components.github.PRFilterDropdowns.01f3f3d161', 'Author'),
      value: filterAuthorsValue(parsed.authors, t),
      reset: { authors: base.authors }
    })
  }
  if (!sameValues(parsed.labels, base.labels)) {
    pills.push({
      key: 'label',
      label: t('auto.components.github.PRFilterDropdowns.9d0f2eda6d', 'Label'),
      value: filterLabelsValue(parsed.labels, t),
      reset: { labels: base.labels }
    })
  }
  if (reviewer?.kind !== baseReviewer?.kind || reviewer?.login !== baseReviewer?.login) {
    pills.push({
      key: 'reviewer',
      label:
        (reviewer ?? baseReviewer)?.kind === 'reviewed-by'
          ? t('auto.components.github.PRFilterDropdowns.7f1ba66c3e', 'Reviewed by')
          : t('auto.components.github.PRFilterDropdowns.b27b7e526c', 'Review from'),
      value: reviewer?.login ?? null,
      reset: { reviewer: baseReviewer }
    })
  }
  if (parsed.scope !== 'pr' && parsed.issueType !== base.issueType) {
    pills.push({
      key: 'type',
      label: t('auto.components.github.PRFilterSections.issueType', 'Type'),
      value: parsed.issueType,
      reset: { issueType: base.issueType }
    })
  }
  if (parsed.assignee !== base.assignee) {
    pills.push({
      key: 'assignee',
      label: t('auto.components.github.PRFilterDropdowns.979be3cf6b', 'Assignee'),
      value: parsed.assignee,
      reset: { assignee: base.assignee }
    })
  }
  return pills
}

export function PRFilterPills({
  pills,
  onChange
}: {
  pills: readonly FilterPill[]
  onChange: (change: PRFilterChange) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-wrap gap-1.5">
      {pills.map(({ key, label, value, reset }) => (
        <ActivePill
          key={key}
          label={label}
          value={value ?? t('auto.components.github.PRFilterDropdowns.anyState', 'Any')}
          onClear={() => onChange(reset)}
        />
      ))}
    </div>
  )
}
