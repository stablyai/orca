import { describe, expect, it } from 'vitest'
import { CLOUD_BOT_APPROVAL_TOGGLE_AT_LAUNCH, showApprovalToggle } from './cloud-bot-publish-policy'

describe('the approval toggle at launch (L17)', () => {
  it('is hidden for a bot without approval_required, and shown for one that has it on', () => {
    expect(CLOUD_BOT_APPROVAL_TOGGLE_AT_LAUNCH).toBe(false)
    expect(showApprovalToggle(false)).toBe(false)
    expect(showApprovalToggle(true)).toBe(true)
  })
})
