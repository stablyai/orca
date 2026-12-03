import { describe, expect, it } from 'vitest'
import { automationRunErrorText, automationRunModelUnavailable } from './automation-run-error-copy'

const STORED = "The agent couldn't use gpt-sample-1. Pick another model and send again."
const UNKNOWN = "This model isn't available. Change it in Edit."

describe('a run whose agent could not use its model', () => {
  it('names the recorded model and points to Edit', () => {
    const run = {
      error: STORED,
      errorCode: 'agentModelUnavailable',
      errorParams: { model: 'gpt-sample-1' }
    }
    expect(automationRunErrorText(run)).toBe("gpt-sample-1 isn't available. Change it in Edit.")
    expect(automationRunModelUnavailable(run)).toEqual({
      before: '',
      model: 'gpt-sample-1',
      after: " isn't available. Change it in Edit."
    })
  })

  it('says "This model" when the run recorded none fit to show', () => {
    for (const errorParams of [
      undefined,
      { model: '\u202egpt-sample-1' },
      { model: 'gpt-sample-1 ' },
      { model: '[redacted-path]' }
    ]) {
      const run = { error: STORED, errorCode: 'agentModelUnavailable', errorParams }
      expect(automationRunErrorText(run)).toBe(UNKNOWN)
      expect(automationRunModelUnavailable(run)).toEqual({
        before: UNKNOWN,
        model: null,
        after: ''
      })
    }
  })

  // Only main's code unlocks the new message: a record without it shows what it stored, as before.
  it('keeps the stored sentence of a run without the code, and of codes this build does not know', () => {
    expect(automationRunErrorText({ error: STORED })).toBe(STORED)
    expect(automationRunModelUnavailable({})).toBeNull()
    expect(automationRunErrorText({ error: STORED, errorCode: 'someNewerCode' })).toBe(STORED)
    expect(automationRunModelUnavailable({ errorCode: 'agentNoCompletion' })).toBeNull()
  })
})
