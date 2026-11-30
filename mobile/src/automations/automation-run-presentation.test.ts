import { describe, expect, it } from 'vitest'
import type { Translate } from '../i18n/mobile-i18n'
import { automationRunErrorText } from './automation-run-presentation'

const t: Translate = (_key, fallback, options) => {
  const params: Record<string, unknown> = options ?? {}
  return fallback.replace(/\{\{(\w+)\}\}/g, (match, name: string) => {
    const value = params[name]
    return typeof value === 'string' ? value : match
  })
}

const STORED = "Codex couldn't use model-x. Pick another model and send again."
const NAMED = "model-x isn't available. Change it in Edit."
const UNKNOWN = "This model isn't available. Change it in Edit."
type RunFields = Parameters<typeof automationRunErrorText>[0]
const run = (fields: RunFields): RunFields => fields

describe('a run whose agent could not use its model, on mobile', () => {
  it('names the recorded model, or says "This model" when none is fit to show', () => {
    const coded = { error: STORED, errorCode: 'agentModelUnavailable' }
    expect(automationRunErrorText(run({ ...coded, errorParams: { model: 'model-x' } }), t)).toBe(
      NAMED
    )
    for (const errorParams of [undefined, { model: '\u202emodel-x' }, { model: 'a b' }]) {
      expect(automationRunErrorText(run({ ...coded, errorParams }), t)).toBe(UNKNOWN)
    }
  })

  it('rewords the sentence an older run stored by a known agent', () => {
    expect(automationRunErrorText(run({ error: STORED }), t)).toBe(NAMED)
    const unnamed = "Claude couldn't use this model. Pick another model and send again."
    expect(automationRunErrorText(run({ error: unnamed }), t)).toBe(UNKNOWN)
    const notAnId = "Codex couldn't use [redacted-path]. Pick another model and send again."
    expect(automationRunErrorText(run({ error: notAnId }), t)).toBe(UNKNOWN)
  })

  it('keeps every other stored error as it is', () => {
    for (const error of [
      'The sample worker could not start.',
      "Mallory couldn't use model-x. Pick another model and send again.",
      "Codex couldn't use \u202eevil. Pick another model and send again.",
      `${STORED}\n${STORED}`,
      "Codex couldn't use model-x. Update Codex to 2.1.0 or later to keep it after a restart, or pick another model and send again."
    ]) {
      expect(automationRunErrorText(run({ error }), t)).toBe(error)
    }
    expect(automationRunErrorText(run({ error: STORED, errorCode: 'someNewerCode' }), t)).toBe(
      STORED
    )
    expect(automationRunErrorText(run({ error: null }), t)).toBeNull()
  })
})
