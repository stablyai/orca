import { describe, expect, it } from 'vitest'
import {
  computeStatusChips,
  computeTabCounts,
  extractRelatedLinks,
  filterByViewTab,
  formatCompactRelativeTime,
  groupTasksByStatus,
  normalizeStatusCategory,
  priorityRank,
  sortTasks
} from './task-split-list-model'
import type { NormalizedTaskItem } from './types'

const SAMPLE: NormalizedTaskItem[] = [
  {
    id: '1',
    source: 'notion',
    title: 'Alpha task',
    url: 'https://notion.so/1',
    status: 'Not started',
    category: 'todo',
    priority: 'High',
    assignees: ['Omar Perez Ortiz'],
    editedAt: '2026-12-19T10:00:00Z'
  },
  {
    id: '2',
    source: 'notion',
    title: 'Beta task',
    url: 'https://notion.so/2',
    status: 'To test',
    category: 'in_review',
    priority: 'Medium',
    assignees: ['Omar Perez Ortiz'],
    editedAt: '2026-12-21T08:00:00Z'
  },
  {
    id: '3',
    source: 'notion',
    title: 'Gamma task',
    url: 'https://notion.so/3',
    status: 'Deployed',
    category: 'done',
    priority: 'Low',
    assignees: ['Andres'],
    editedAt: '2026-12-15T10:00:00Z'
  }
]

describe('task-split-list-model', () => {
  it('normalizes source-native statuses into ordered categories', () => {
    expect(normalizeStatusCategory('todo', 'Not started')).toBe('todo')
    expect(normalizeStatusCategory('in_progress', 'Review')).toBe('in_review')
    expect(normalizeStatusCategory('in_progress', 'To test')).toBe('in_review')
    expect(normalizeStatusCategory('in_progress', 'To be deployed')).toBe('in_review')
    expect(normalizeStatusCategory('done', 'Deployed')).toBe('done')
    expect(normalizeStatusCategory(null, 'Cancelled')).toBe('cancelled')
  })

  it('computes tab counts and filters views', () => {
    expect(computeTabCounts(SAMPLE, 'Omar')).toEqual({ mine: 2, sprint: 1, open: 2, all: 3 })
    expect(filterByViewTab(SAMPLE, 'open').map((t) => t.id)).toEqual(['1', '2'])
    expect(filterByViewTab(SAMPLE, 'sprint').map((t) => t.id)).toEqual(['2'])
    expect(filterByViewTab(SAMPLE, 'mine', 'Omar').map((t) => t.id)).toEqual(['1', '2'])
  })

  it('computes ordered status chips with counts', () => {
    const chips = computeStatusChips(SAMPLE, 'All')
    expect(chips.map((c) => [c.label, c.count])).toEqual([
      ['All', 3],
      ['Not started', 1],
      ['To test', 1],
      ['Deployed', 1]
    ])
  })

  it('sorts by edited desc and priority desc', () => {
    expect(sortTasks(SAMPLE, 'edited', 'desc').map((t) => t.id)).toEqual(['2', '1', '3'])
    expect(sortTasks(SAMPLE, 'priority', 'desc').map((t) => t.id)).toEqual(['1', '2', '3'])
    expect(priorityRank('Urgent')).toBeGreaterThan(priorityRank('High'))
  })

  it('groups tasks by status in normalized category order', () => {
    const groups = groupTasksByStatus(SAMPLE)
    expect(groups.map((g) => g.status)).toEqual(['Not started', 'To test', 'Deployed'])
  })

  it('extracts unique markdown links and formats compact relative time', () => {
    const links = extractRelatedLinks(
      'See [Spec](https://notion.so/spec) and [PR](https://github.com/org/repo/pull/1) and [Dup](https://notion.so/spec).'
    )
    expect(links).toEqual([
      { label: 'Spec', url: 'https://notion.so/spec' },
      { label: 'PR', url: 'https://github.com/org/repo/pull/1' }
    ])
    const now = Date.parse('2026-12-21T10:00:00Z')
    expect(formatCompactRelativeTime('2026-12-19T10:00:00Z', now)).toBe('2d')
    expect(formatCompactRelativeTime('2026-12-21T07:00:00Z', now)).toBe('3h')
  })
})
