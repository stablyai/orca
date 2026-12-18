export const COLUMNS = [
  { id: 'queued', title: 'Queued' },
  { id: 'spec', title: 'Spec' },
  { id: 'in-progress', title: 'In progress' },
  { id: 'review', title: 'Review' },
  { id: 'done', title: 'Done' }
] as const

export type ColumnId = (typeof COLUMNS)[number]['id']
