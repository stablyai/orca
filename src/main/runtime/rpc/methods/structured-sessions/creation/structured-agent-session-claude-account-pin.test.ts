import { describe, expect, it } from 'vitest'
import { refuseStructuredClaudeCreateInPinnedProject } from './structured-agent-session-claude-account-pin'

const WORKSPACE_ID = 'repo-1::/work/repo-1'

function runtimeWith(claude: unknown) {
  return { listRepos: () => [{ id: 'repo-1', agentAccounts: { claude } }] } as never
}

describe('refuseStructuredClaudeCreateInPinnedProject', () => {
  it('refuses a Claude chat in a project pinned to an account', () => {
    expect(() =>
      refuseStructuredClaudeCreateInPinnedProject({
        runtime: runtimeWith({ mode: 'account', accountId: 'acct-1' }),
        agent: 'claude',
        workspaceId: WORKSPACE_ID
      })
    ).toThrow(
      expect.objectContaining({
        refusal: expect.objectContaining({ code: 'agent_session_operation_invalid' })
      })
    )
  })

  it('allows unpinned projects and other agents', () => {
    const unpinned = { runtime: runtimeWith({ mode: 'active' }), workspaceId: WORKSPACE_ID }
    expect(() =>
      refuseStructuredClaudeCreateInPinnedProject({ ...unpinned, agent: 'claude' })
    ).not.toThrow()
    expect(() =>
      refuseStructuredClaudeCreateInPinnedProject({
        runtime: runtimeWith({ mode: 'account', accountId: 'acct-1' }),
        agent: 'codex',
        workspaceId: WORKSPACE_ID
      })
    ).not.toThrow()
  })
})
