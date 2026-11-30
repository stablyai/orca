import { describe, expect, it } from 'vitest'
import { applyAutomationAccountPatch } from './automation-account-patch'

describe('applyAutomationAccountPatch', () => {
  it('removes the stored fields on an empty string', () => {
    const automation: { account?: string; accountFallback?: 'host' } = {
      account: 'work@example.com',
      accountFallback: 'host'
    }
    applyAutomationAccountPatch(automation, '', '')
    expect(automation).not.toHaveProperty('account')
    expect(automation).not.toHaveProperty('accountFallback')
  })

  it('sets a value and leaves an absent field alone', () => {
    const automation: { account?: string; accountFallback?: 'host' } = { accountFallback: 'host' }
    applyAutomationAccountPatch(automation, 'system', undefined)
    expect(automation).toEqual({ account: 'system', accountFallback: 'host' })
  })
})
