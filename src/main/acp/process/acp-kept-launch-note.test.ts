import { describe, expect, it } from 'vitest'
import { acpKeptLaunchAccount, acpLaunchNote } from './acp-kept-launch-permission'

describe('the kept ACP launch note', () => {
  it('hands back the saved account the agent launched on, and none an older note never said', () => {
    expect(acpKeptLaunchAccount(acpLaunchNote(true, 'k1', 'acct-1'))).toBe('acct-1')
    expect(acpKeptLaunchAccount(acpLaunchNote(false, '', ''))).toBe('')
    expect(acpKeptLaunchAccount('full-access tools=k1')).toBe('unsaid')
    expect(acpLaunchNote(true, 'k1', 'acct-1')).toBe('full-access account=acct-1 tools=k1')
  })
})
