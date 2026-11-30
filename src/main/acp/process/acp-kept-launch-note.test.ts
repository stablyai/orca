import { describe, expect, it } from 'vitest'
import {
  acpKeptLaunchAccount,
  acpKeptLaunchTemp,
  acpLaunchNote
} from './acp-kept-launch-permission'

describe('the kept ACP launch note', () => {
  it('hands back the account and temp folder the agent launched with, apart from older notes', () => {
    const note = acpLaunchNote(true, 'k1', { account: 'acct-1', temp: 'ab12cd34ef-0a0b0c' })
    expect(note).toBe('full-access account=acct-1 tmp=ab12cd34ef-0a0b0c tools=k1')
    expect(acpKeptLaunchAccount(note)).toBe('acct-1')
    expect(acpKeptLaunchTemp(note)).toBe('ab12cd34ef-0a0b0c')
    // No saved account selected and a login no saved account names stay apart.
    expect(acpKeptLaunchAccount(acpLaunchNote(false, '', { account: '' }))).toBe('')
    expect(acpKeptLaunchAccount(acpLaunchNote(false, '', { account: null }))).toBeNull()
    expect(acpKeptLaunchAccount('full-access tools=k1')).toBe('unsaid')
    expect(acpKeptLaunchTemp('full-access tools=k1')).toBeNull()
  })
})
