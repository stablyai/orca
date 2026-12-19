import { describe, expect, it } from 'vitest'
import { federatedAttachmentRanAgent } from './federation-worker-usage'

describe('a paired-server worker attachment', () => {
  it('reads usage only when an agent took the brief, even if a failed start kept its worktree', () => {
    const worktree = 'repo-1::/home/user/repo'
    expect(
      federatedAttachmentRanAgent({ state: 'succeeded', stage: 'settled', worktree_id: worktree })
    ).toBe(true)
    // Failed after the brief: its turns ran.
    expect(
      federatedAttachmentRanAgent({
        state: 'failed',
        stage: 'process_stopped',
        worktree_id: worktree
      })
    ).toBe(true)
    // Failed before the brief: the worktree holds only earlier sessions.
    expect(
      federatedAttachmentRanAgent({
        state: 'failed',
        stage: 'agent_readiness',
        worktree_id: worktree
      })
    ).toBe(false)
    expect(
      federatedAttachmentRanAgent({ state: 'failed', stage: 'setup_wait', worktree_id: worktree })
    ).toBe(false)
    // The write of the brief itself failed, possibly before any of it went in.
    expect(
      federatedAttachmentRanAgent({
        state: 'failed',
        stage: 'dispatch_input',
        worktree_id: worktree
      })
    ).toBe(false)
    expect(
      federatedAttachmentRanAgent({ state: 'succeeded', stage: 'settled', worktree_id: null })
    ).toBe(false)
  })
})
