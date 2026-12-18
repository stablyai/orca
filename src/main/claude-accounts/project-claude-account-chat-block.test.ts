import { describe, expect, it } from 'vitest'
import { isClaudeChatBlockedByProjectPin } from './project-claude-account-chat-block'

const WORKSPACE_ID = 'repo-1::/work/repo-1'
const pinned = { mode: 'account', accountId: 'acct-1' }

function repos(extra: Record<string, unknown> = {}) {
  return [{ id: 'repo-1', agentAccounts: { claude: pinned }, ...extra }] as never
}

describe('isClaudeChatBlockedByProjectPin', () => {
  it('blocks a chat in a project pinned to an account', () => {
    expect(
      isClaudeChatBlockedByProjectPin({
        repos: repos(),
        workspaceId: WORKSPACE_ID,
        wslDistro: null
      })
    ).toBe(true)
  })

  it('does not block where the pin is ignored: SSH repos and WSL projects', () => {
    expect(
      isClaudeChatBlockedByProjectPin({
        repos: repos({ connectionId: 'ssh-1' }),
        workspaceId: WORKSPACE_ID,
        wslDistro: null
      })
    ).toBe(false)
    expect(
      isClaudeChatBlockedByProjectPin({
        repos: repos(),
        workspaceId: WORKSPACE_ID,
        wslDistro: 'Ubuntu'
      })
    ).toBe(false)
  })
})
