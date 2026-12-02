import { describe, expect, it } from 'vitest'
import { acpKeptLaunchAccount, acpLaunchNote } from './acp-kept-launch-permission'

describe('the kept ACP launch note', () => {
  it('hands back the account the agent launched on, apart from older notes', () => {
    const note = acpLaunchNote(true, 'k1', { account: 'acct-1' })
    expect(note).toBe('full-access account=acct-1 tools=k1')
    expect(acpKeptLaunchAccount(note)).toBe('acct-1')
    // No saved account selected and a login no saved account names stay apart.
    expect(acpKeptLaunchAccount(acpLaunchNote(false, '', { account: '' }))).toBe('')
    expect(acpKeptLaunchAccount(acpLaunchNote(false, '', { account: null }))).toBeNull()
    expect(acpKeptLaunchAccount('full-access tools=k1')).toBe('unsaid')
  })
})
