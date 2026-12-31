import type { AppState } from '../../types'
import type {
  GitHubProjectFieldMutationValue,
  GitHubProjectRow,
  GitHubProjectTable
} from '../../../../../shared/github/projects/project-types'

// Patch field optimistically for immediate render; next authoritative refresh replaces it.
export function optimisticFieldValueFromMutation(
  table: GitHubProjectTable,
  fieldId: string,
  value: GitHubProjectFieldMutationValue
): GitHubProjectTable['rows'][number]['fieldValuesByFieldId'][string] | null {
  // Board column fields can be hidden from the view's visible fields.
  const field = [
    ...table.selectedView.fields,
    ...(table.selectedView.verticalGroupByFields ?? []),
    ...table.selectedView.groupByFields
  ].find((f) => f.id === fieldId)
  switch (value.kind) {
    case 'single-select': {
      if (field?.kind === 'single-select') {
        const option = field.options.find((o) => o.id === value.optionId)
        if (option) {
          return {
            kind: 'single-select',
            fieldId,
            optionId: option.id,
            name: option.name,
            color: option.color
          }
        }
      }
      return {
        kind: 'single-select',
        fieldId,
        optionId: value.optionId,
        name: '',
        color: ''
      }
    }
    case 'iteration': {
      if (field?.kind === 'iteration') {
        const iteration = field.iterations.find((i) => i.id === value.iterationId)
        if (iteration) {
          return {
            kind: 'iteration',
            fieldId,
            iterationId: iteration.id,
            title: iteration.title,
            startDate: iteration.startDate,
            duration: iteration.duration
          }
        }
      }
      return {
        kind: 'iteration',
        fieldId,
        iterationId: value.iterationId,
        title: '',
        startDate: '',
        duration: 0
      }
    }
    case 'text':
      return { kind: 'text', fieldId, text: value.text }
    case 'number':
      return { kind: 'number', fieldId, number: value.number }
    case 'date':
      return { kind: 'date', fieldId, date: value.date }
  }
  return null
}

export function applyRowPatch(
  set: (fn: (s: AppState) => Partial<AppState>) => void,
  cacheKey: string,
  rowId: string,
  nextRow: GitHubProjectRow
): void {
  set((s) => {
    const entry = s.projectViewCache[cacheKey]
    if (!entry?.data) {
      return s
    }
    const rowIndex = entry.data.rows.findIndex((r) => r.id === rowId)
    if (rowIndex === -1) {
      return s
    }
    const rows = [...entry.data.rows]
    rows[rowIndex] = nextRow
    return {
      projectViewCache: {
        ...s.projectViewCache,
        [cacheKey]: {
          ...entry,
          data: { ...entry.data, rows }
        }
      }
    }
  })
}

function undoListEdit<T>(current: T[], before: T[], edited: T[], keyOf: (item: T) => string): T[] {
  if (current === edited) {
    return before
  }
  const without = (items: T[], others: T[]): T[] => {
    const keys = new Set(others.map(keyOf))
    return items.filter((item) => !keys.has(keyOf(item)))
  }
  const added = without(edited, before)
  const removed = without(before, edited)
  const kept = without(current, added)
  return [...kept, ...without(removed, kept)]
}

type RowContent = GitHubProjectRow['content']

export type ProjectRowContentEdit = {
  cacheKey: string
  rowId: string
  before: RowContent
  edited: RowContent
}

function undoContentEdit(
  content: RowContent,
  { before, edited }: ProjectRowContentEdit
): RowContent {
  return {
    ...content,
    title: content.title === edited.title ? before.title : content.title,
    body: content.body === edited.body ? before.body : content.body,
    labels: undoListEdit(content.labels, before.labels, edited.labels, (l) => l.name),
    assignees: undoListEdit(content.assignees, before.assignees, edited.assignees, (u) => u.login)
  }
}

/** Takes back only what a refused edit changed; other edits of the row may have been saved meanwhile. */
export function undoRowContentEdit(
  set: (fn: (s: AppState) => Partial<AppState>) => void,
  get: () => AppState,
  refused: ProjectRowContentEdit,
  pendingEdits: ProjectRowContentEdit[]
): void {
  const { cacheKey, rowId } = refused
  // Later edits started from the refused values, so their own undo must not bring them back.
  for (const later of pendingEdits.slice(pendingEdits.indexOf(refused) + 1)) {
    if (later.cacheKey === cacheKey && later.rowId === rowId) {
      later.before = undoContentEdit(later.before, refused)
      later.edited = undoContentEdit(later.edited, refused)
    }
  }
  const row = get().projectViewCache[cacheKey]?.data?.rows.find((r) => r.id === rowId)
  if (row) {
    applyRowPatch(set, cacheKey, rowId, { ...row, content: undoContentEdit(row.content, refused) })
  }
}

export function parseSlugAndNumber(
  row: GitHubProjectRow
): { owner: string; repo: string; number: number } | null {
  if (!row.content.repository || row.content.number == null) {
    return null
  }
  const parts = row.content.repository.split('/')
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return null
  }
  return { owner: parts[0], repo: parts[1], number: row.content.number }
}
