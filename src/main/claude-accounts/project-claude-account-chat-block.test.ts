import { describe, expect, it } from 'vitest'
import type { Repo } from '../../shared/repository/repo-types'
import { isClaudeChatBlockedByProjectPin } from './project-claude-account-chat-block'

const WORKSPACE_ID = 'repo-1::/work/repo-1'
function repos(extra: Partial<Repo> = {}): Repo[] {
  return [
    {
      id: 'repo-1',
      path: '/work/repo-1',
      displayName: 'repo-1',
      badgeColor: '#000000',
      addedAt: 0,
      agentAccounts: { claude: { mode: 'account', accountId: 'acct-1' } },
      ...extra
    }
  ]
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
