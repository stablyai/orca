import { describe, expect, it } from 'vitest'
import {
  linearIssueListFailure,
  taskLinearIssueListSchema
} from './task-source-search-reply-schema'

const row = {
  id: 'issue-1',
  identifier: 'ENG-1',
  title: 'Keep my issues on screen',
  url: 'https://linear.app/acme/issue/ENG-1',
  updatedAt: '2026-12-31T00:00:00Z',
  priority: 1,
  labels: [],
  state: { name: 'In Progress', type: 'started', color: '#000' },
  team: { id: 'team-1', name: 'Engineering', key: 'ENG' }
}

describe('Linear issue list envelopes', () => {
  it('keeps the workspace reason when rows are empty so the list can show Retry', () => {
    const parsed = taskLinearIssueListSchema.parse({
      items: [],
      errors: [{ type: 'network', message: 'Unable to load Linear issues. Try again.' }]
    })
    expect(parsed.items).toEqual([])
    expect(parsed.errors).toHaveLength(1)
    expect(linearIssueListFailure(parsed)).toBe('Unable to load Linear issues. Try again.')
  })

  it('keeps readable rows next to the workspace reason instead of calling the list empty', () => {
    const parsed = taskLinearIssueListSchema.parse({
      items: [row],
      errors: [{ type: 'rate_limited', message: 'Unable to load Linear issues. Try again.' }]
    })
    expect(parsed.items).toHaveLength(1)
    expect(linearIssueListFailure(parsed)).toBe('Unable to load Linear issues. Try again.')
  })

  it('treats a healthy items envelope and a bare search array as no failure', () => {
    expect(linearIssueListFailure(taskLinearIssueListSchema.parse({ items: [row] }))).toBeNull()
    expect(linearIssueListFailure(taskLinearIssueListSchema.parse([row]))).toBeNull()
  })

  it('still reports a failure when the host sent an error entry without readable text', () => {
    const parsed = taskLinearIssueListSchema.parse({ items: [], errors: [{ workspaceId: 'w-1' }] })
    expect(linearIssueListFailure(parsed)).toBe('Unable to load Linear issues. Try again.')
  })
})
