import { expect, it } from 'vitest'
import { countSprintTasks } from './quibo-sprint-counts'

it('counts review statuses by name and every other status by its group', () => {
  expect(
    countSprintTasks([
      { status: 'In review', bucket: 'in_progress' },
      { status: 'REVIEW', bucket: 'in_progress' },
      { status: 'Needs review', bucket: 'todo' },
      { status: 'Review', bucket: null },
      { status: 'In progress', bucket: 'in_progress' },
      { status: 'To test', bucket: 'in_progress' },
      { status: 'Done', bucket: 'done' },
      { status: 'Not started', bucket: 'todo' },
      { status: 'Backlog', bucket: null },
      { status: null, bucket: null }
    ])
  ).toEqual({ total: 10, inProgress: 2, review: 4, notStarted: 3, done: 1 })
})
