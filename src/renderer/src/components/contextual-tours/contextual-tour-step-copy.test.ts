import { describe, expect, it } from 'vitest'
import { getLocalizedContextualTourStepCopy } from './contextual-tour-step-copy'

describe('contextual tour folder-workspace copy', () => {
  const folderAwareSteps = [
    'workspace-creation-project',
    'workspace-creation-name',
    'workspace-creation-agent',
    'agent-sessions-parallel',
    'floating-workspace-scratchpad'
  ] as const

  it('never mentions worktrees, branches, or issues/PRs for folder workspaces', () => {
    for (const stepId of folderAwareSteps) {
      const copy = getLocalizedContextualTourStepCopy(stepId, { isFolderWorkspace: true })
      expect(copy).toBeDefined()
      const combined = `${copy!.title} ${copy!.body}`.toLowerCase()
      expect(combined, stepId).not.toMatch(/worktree|branch|issue|\bpr\b/)
    }
  })

  it('keeps git-specific copy for git worktrees', () => {
    expect(getLocalizedContextualTourStepCopy('workspace-creation-project')?.body).toContain(
      'worktree'
    )
    expect(getLocalizedContextualTourStepCopy('workspace-creation-name')?.body).toContain(
      'issue or PR'
    )
    expect(getLocalizedContextualTourStepCopy('workspace-creation-agent')?.body).toContain(
      'worktree'
    )
    expect(getLocalizedContextualTourStepCopy('agent-sessions-parallel')?.body).toContain(
      'worktree'
    )
  })
})
