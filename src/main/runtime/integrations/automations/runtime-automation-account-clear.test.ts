import { describe, expect, it } from 'vitest'
import type { AutomationUpdateInput } from '../../../../shared/automations/automation-definition'
import { copyRuntimeAutomationPatchValues } from './runtime-automation-update-value'

describe('copyRuntimeAutomationPatchValues', () => {
  it('carries an account clear into the patch', () => {
    const patch: AutomationUpdateInput = {}
    copyRuntimeAutomationPatchValues({ account: '', accountFallback: '' }, patch)
    expect(patch).toEqual({ account: '', accountFallback: '' })
  })
})
