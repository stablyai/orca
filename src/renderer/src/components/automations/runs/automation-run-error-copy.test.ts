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

  it('says "This model" when the run recorded none fit to show', () => {
    for (const errorParams of [
      undefined,
      { model: '\u202emodel-x' },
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

  it('rewords the Chat sentence an older run stored, whose "send again" fits no run', () => {
    expect(automationRunErrorText({ error: STORED })).toBe(
      "model-x isn't available. Change it in Edit."
    )
    expect(automationRunModelUnavailable({ error: STORED })?.model).toBe('model-x')
    const unnamed = "Claude couldn't use this model. Pick another model and send again."
    expect(automationRunErrorText({ error: unnamed })).toBe(UNKNOWN)
    const notAnId = "Codex couldn't use [redacted-path]. Pick another model and send again."
    expect(automationRunErrorText({ error: notAnId })).toBe(UNKNOWN)
    // Main replaced format characters in what it stored, so this line is not one it stored.
    const bidi = "Codex couldn't use \u202eevil. Pick another model and send again."
    expect(automationRunErrorText({ error: bidi })).toBe(bidi)
  })

  it('keeps the stored error for other failures, unknown agents and codes, and existing chats', () => {
    const other = 'The sample worker could not start.'
    const stranger = "Mallory couldn't use model-x. Pick another model and send again."
    expect(automationRunErrorText({ error: other })).toBe(other)
    expect(automationRunErrorText({ error: stranger })).toBe(stranger)
    expect(automationRunErrorText({ error: STORED, errorCode: 'someNewerCode' })).toBe(STORED)
    expect(automationRunErrorText({ error: STORED }, undefined, 'chat')).toBe(STORED)
    expect(automationRunModelUnavailable({ error: STORED }, 'chat')).toBeNull()
    expect(automationRunModelUnavailable({ error: other, errorCode: 'agentNoCompletion' })).toBe(
      null
    )
  })
})
