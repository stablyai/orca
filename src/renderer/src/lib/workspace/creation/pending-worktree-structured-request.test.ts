import { expect, it } from 'vitest'
import { makeVisiblePendingWorktreeCreation } from './pending-worktree-creation.test-fixture'
import { projectPendingStructuredWorktreeRequest } from './pending-worktree-structured-request'
import { pendingCreationChatOptions } from './pending-worktree-creation'

it('restores the original copy only on its own agent before chat handoff', () => {
  const pending = makeVisiblePendingWorktreeCreation('pending')
  pending.request.launchInputs = { chatSessionOptions: { agentCopy: 'codex.work', model: 'old' } }
  pending.chatLaunchPick = { agent: 'claude', options: {} }
  expect(
    projectPendingStructuredWorktreeRequest(pending, pending.request).launchInputs
      ?.chatSessionOptions
  ).toEqual({})
  pending.chatLaunchPick = { agent: 'codex', options: { model: 'new' } }
  const launch = projectPendingStructuredWorktreeRequest(pending, pending.request)
  expect(launch.launchInputs?.chatSessionOptions).toEqual({ agentCopy: 'codex.work', model: 'new' })
  expect(launch.launchInputs?.sessionOptions).toEqual({ agentCopy: 'codex.work', model: 'new' })
  expect(pendingCreationChatOptions(pending)).toEqual({ agentCopy: 'codex.work', model: 'new' })
})
