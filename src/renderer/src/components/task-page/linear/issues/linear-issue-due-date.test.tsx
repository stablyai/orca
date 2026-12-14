// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { TaskPageComposerActionsModel } from '../../use-task-page-composer-actions'
import { TaskPageLinearIssueBoardColumns } from './IssueBoardColumns'
import { TaskPageLinearIssueTable } from './IssueTable'

vi.mock('./task-page-linear-state-cell', () => ({ LinearStateCell: () => null }))
vi.mock('../../task-page-source-context', () => ({ formatRelativeTime: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function issue(type: string, dueDate?: string | null) {
  const id = `${type}-${dueDate}`
  return {
    id,
    identifier: id,
    title: id,
    state: { type, name: type, color: '' },
    team: { id: 'team', name: 'Team', key: 'T' },
    labels: [],
    labelIds: [],
    priority: 0,
    updatedAt: '',
    url: '',
    dueDate
  }
}

it.each([
  { name: 'list', View: TaskPageLinearIssueTable },
  { name: 'board', View: TaskPageLinearIssueBoardColumns }
])('keeps calendar days local and marks only past, open deadlines in the $name', ({ View }) => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 2, 8, 23, 30) })
  const issues = [
    issue('open', '2025-12-31'),
    issue('unstarted', '2026-03-07'),
    issue('started', '2026-03-07'),
    issue('triage', '2026-03-07'),
    issue('backlog', '2024-02-29'),
    issue('completed', '2026-03-07'),
    issue('canceled', '2026-03-07'),
    issue('started', '2026-03-08'),
    issue('started', '2026-03-09'),
    issue('started', '2026-02-30'),
    issue('started', '2026-3-08'),
    issue('started', '2026-03-08T00:00:00Z'),
    issue('started', ''),
    issue('started', null),
    issue('started')
  ]
  const model: Partial<TaskPageComposerActionsModel> = {
    linearIssueListRows: issues.map((item) => ({ type: 'issue', issue: item })),
    linearBoardSections: [{ key: 'all', label: 'All', issues }],
    linearBoardUpdatingIssueIds: new Set(),
    linearIssueAttachmentIndex: new Map(),
    effectiveLinearDisplayProperties: new Set()
  }
  const { container } = render(
    <TooltipProvider>
      <View model={model as TaskPageComposerActionsModel} />
    </TooltipProvider>
  )
  expect(
    Array.from(container.querySelectorAll('time'), (time) => [
      time.textContent,
      time.classList.contains('text-destructive')
    ])
  ).toEqual([
    ['Dec 31, 2025', true],
    ['Mar 7', true],
    ['Mar 7', true],
    ['Mar 7', true],
    ['Feb 29, 2024', true],
    ['Mar 7', false],
    ['Mar 7', false],
    ['Mar 8', false],
    ['Mar 9', false]
  ])
})
