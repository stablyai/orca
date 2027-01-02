import { describe, expect, it } from 'vitest'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { LinearWorkflowState } from '../../../../../../shared/linear/workspace-types'
import { groupLinearIssues } from './task-page-linear-issue-grouping'

function makeIssue(id: string, state: LinearIssue['state']): LinearIssue {
  return {
    id,
    identifier: id,
    title: id,
    url: `https://linear.app/acme/issue/${id}`,
    description: undefined,
    priority: 2,
    state,
    assignee: undefined,
    team: { id: 'team-1', name: 'Engineering', key: 'ENG' },
    labels: [],
    labelIds: [],
    updatedAt: '2026-12-01T00:00:00.000Z'
  }
}

const workflowStates: LinearWorkflowState[] = [
  { id: 'st-backlog', name: 'Backlog', type: 'backlog', color: '#999999', position: 0 },
  { id: 'st-todo', name: 'Todo', type: 'unstarted', color: '#e2b93b', position: 1 },
  { id: 'st-done', name: 'Done', type: 'completed', color: '#5e6ad2', position: 2 }
]

describe('groupLinearIssues with workflowStates', () => {
  it('keeps empty status columns in workflow order with drop state metadata', () => {
    const doneIssue = makeIssue('ENG-1', {
      name: 'Done',
      type: 'completed',
      color: '#5e6ad2',
      position: 2
    })

    const sections = groupLinearIssues([doneIssue], 'status', 'priority', undefined, workflowStates)

    expect(sections.map((section) => section.label)).toEqual(['Backlog', 'Todo', 'Done'])
    expect(sections.map((section) => section.issues.length)).toEqual([0, 0, 1])
    expect(sections[1].state).toEqual({
      name: 'Todo',
      type: 'unstarted',
      color: '#e2b93b',
      position: 1
    })
  })

  it('does not duplicate status columns that already have issues', () => {
    const todoIssue = makeIssue('ENG-2', {
      name: 'Todo',
      type: 'unstarted',
      color: '#e2b93b',
      position: 1
    })

    const sections = groupLinearIssues([todoIssue], 'status', 'priority', undefined, [
      ...workflowStates,
      { id: 'st-todo-dup', name: 'Todo', type: 'unstarted', color: '#e2b93b', position: 1 }
    ])

    expect(sections.map((section) => section.label)).toEqual(['Backlog', 'Todo', 'Done'])
    expect(sections[1].issues).toEqual([todoIssue])
  })

  it('leaves non-status grouping unchanged when workflowStates are passed', () => {
    const doneIssue = makeIssue('ENG-1', {
      name: 'Done',
      type: 'completed',
      color: '#5e6ad2',
      position: 2
    })

    const sections = groupLinearIssues(
      [doneIssue],
      'priority',
      'priority',
      undefined,
      workflowStates
    )

    expect(sections.map((section) => section.key)).toEqual(['priority:2'])
  })
})
