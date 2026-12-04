import { describe, expect, it } from 'vitest'
import { auditApprovalOf } from './browser-password-agent-audit-record'

describe('auditApprovalOf', () => {
  it('records denied only for a person who declined, and none when Orca could not ask', () => {
    expect(auditApprovalOf({ allowed: false, reason: 'declined' })).toBe('denied')
    expect(auditApprovalOf({ allowed: false, reason: 'unavailable' })).toBe('none')
    expect(auditApprovalOf({ allowed: true, via: 'touch-id' })).toBe('touch-id')
    expect(auditApprovalOf({ allowed: true, via: 'dialog' })).toBe('dialog')
    expect(auditApprovalOf({ allowed: true, via: 'e2e' })).toBe('dialog')
  })
})
