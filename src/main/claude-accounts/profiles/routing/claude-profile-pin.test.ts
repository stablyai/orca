import { describe, expect, it } from 'vitest'
import { pinnedClaudeAccountId } from './claude-profile-pin'
import { CLAUDE_PINNED_ACCOUNT_MISSING_MESSAGE } from './claude-profile-launch-errors'

const lookup = (accountId: string) => accountId === 'team'

describe('pinnedClaudeAccountId', () => {
  it('runs a removed pinned account nowhere rather than under the selection', () => {
    expect(() => pinnedClaudeAccountId({ accountId: 'removed' }, lookup)).toThrow(
      CLAUDE_PINNED_ACCOUNT_MISSING_MESSAGE
    )
  })

  it('keeps the pinned account or the System default', () => {
    expect(pinnedClaudeAccountId({ accountId: 'team' }, lookup)).toBe('team')
    expect(pinnedClaudeAccountId({ accountId: null }, lookup)).toBeNull()
  })
})
