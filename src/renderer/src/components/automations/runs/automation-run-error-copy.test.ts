import { describe, expect, it } from 'vitest'
import { automationRunErrorText, automationRunModelUnavailable } from './automation-run-error-copy'

const STORED = "Codex couldn't use model-x. Pick another model and send again."
const UNKNOWN = "This model isn't available. Change it in Edit."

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

  it('says "This model" when the run recorded none', () => {
    const run = { error: STORED, errorCode: 'agentModelUnavailable' }
    expect(automationRunErrorText(run)).toBe(UNKNOWN)
    expect(automationRunModelUnavailable(run)).toEqual({ before: UNKNOWN, model: null, after: '' })
  })

  it('rewords the Chat sentence an older run stored, whose "send again" fits no run', () => {
    expect(automationRunErrorText({ error: STORED })).toBe(
      "model-x isn't available. Change it in Edit."
    )
    expect(automationRunModelUnavailable({ error: STORED })?.model).toBe('model-x')
  })

  it('keeps the stored error for other failures and codes this build does not know', () => {
    const other = 'The sample worker could not start.'
    expect(automationRunErrorText({ error: other })).toBe(other)
    expect(automationRunErrorText({ error: STORED, errorCode: 'someNewerCode' })).toBe(STORED)
    expect(automationRunModelUnavailable({ error: other, errorCode: 'agentNoCompletion' })).toBe(
      null
    )
    expect(automationRunModelUnavailable({ error: other })).toBeNull()
  })
})
