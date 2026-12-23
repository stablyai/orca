import { describe, expect, it } from 'vitest'
import { formatWorkspaceCreateError } from './workspace-create-error-format'

describe('formatWorkspaceCreateError', () => {
  it("drops Electron's wrapper from a rejected worktrees:create error", () => {
    const error = new Error(
      `Error invoking remote method 'worktrees:create': Error: Branch "feat" was not found locally. Select its remote branch again, or turn off Reuse branch.`
    )

    expect(formatWorkspaceCreateError(error).message).toBe(
      'Branch "feat" was not found locally. Select its remote branch again, or turn off Reuse branch.'
    )
  })
})
