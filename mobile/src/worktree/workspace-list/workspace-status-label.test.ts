import { describe, expect, it } from 'vitest'
import { translateWorkspaceStatusLabel } from './workspace-status-label'

const t = (key: string) => `<${key}>`

describe('translateWorkspaceStatusLabel', () => {
  it('translates only shipped status names and keeps names set on the host', () => {
    expect(translateWorkspaceStatusLabel({ id: 'in-review', label: 'In review' }, t)).toBe(
      '<worktree.workspaceStatus.inReview>'
    )
    expect(translateWorkspaceStatusLabel({ id: 'completed', label: ' ' }, t)).toBe(
      '<worktree.workspaceStatus.done>'
    )
    expect(translateWorkspaceStatusLabel({ id: 'todo', label: 'Backlog' }, t)).toBe('Backlog')
    expect(translateWorkspaceStatusLabel({ id: 'blocked', label: 'Blocked' }, t)).toBe('Blocked')
  })
})
