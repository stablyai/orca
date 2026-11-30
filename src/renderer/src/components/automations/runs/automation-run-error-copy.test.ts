import { describe, expect, it } from 'vitest'
import { automationRunErrorText, automationRunModelUnavailable } from './automation-run-error-copy'

const STORED = "Claude couldn't use model-x. Pick another model and send again."

describe('a run whose agent could not use its model', () => {
  it('names the recorded model and points to Edit', () => {
    const run = {
      error: STORED,
      errorCode: 'agentModelUnavailable',
      errorParams: { model: 'model-x' }
    }
    expect(automationRunErrorText(run)).toBe("model-x isn't available. Change it in Edit.")
    expect(automationRunModelUnavailable(run)).toEqual({
      before: '',
      model: 'model-x',
      after: " isn't available. Change it in Edit."
    })
  })

  it('says "The selected model" when the run recorded none', () => {
    const run = { error: STORED, errorCode: 'agentModelUnavailable' }
    const text = "The selected model isn't available. Change it in Edit."
    expect(automationRunErrorText(run)).toBe(text)
    expect(automationRunModelUnavailable(run)).toEqual({
      before: text,
      model: null,
      after: ''
    })
  })

  it('keeps the stored error for older records and other failures', () => {
    expect(automationRunErrorText({ error: STORED })).toBe(STORED)
    expect(automationRunErrorText({ error: STORED, errorCode: 'someNewerCode' })).toBe(STORED)
    expect(automationRunModelUnavailable({ errorCode: 'agentNoCompletion' })).toBeNull()
    expect(automationRunModelUnavailable({})).toBeNull()
  })
})
