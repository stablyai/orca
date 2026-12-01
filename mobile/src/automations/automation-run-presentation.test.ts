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

const STORED = "The agent couldn't use gpt-sample-1. Pick another model and send again."
const NAMED = "gpt-sample-1 isn't available. Change it in Edit."
const UNKNOWN = "This model isn't available. Change it in Edit."
type RunFields = Parameters<typeof automationRunErrorText>[0]
const run = (fields: RunFields): RunFields => fields

describe('a run whose agent could not use its model, on mobile', () => {
  it('names the recorded model, or says "This model" when none is fit to show', () => {
    const coded = { error: STORED, errorCode: 'agentModelUnavailable' }
    expect(
      automationRunErrorText(run({ ...coded, errorParams: { model: 'gpt-sample-1' } }), t)
    ).toBe(NAMED)
    for (const errorParams of [
      undefined,
      { model: '\u202egpt-sample-1' },
      { model: 'a b' },
      { model: ' gpt-sample-1' }
    ]) {
      expect(automationRunErrorText(run({ ...coded, errorParams }), t)).toBe(UNKNOWN)
    }
  })

  // Only main's code unlocks the new message: a record without it shows what it stored, as before.
  it('keeps the stored error of a run without the code', () => {
    for (const error of [
      STORED,
      "Claude couldn't use this model. Pick another model and send again.",
      'The sample worker could not start.',
      "Codex couldn't use gpt-sample-1. Update Codex to 2.1.0 or later to keep it after a restart, or pick another model and send again."
    ]) {
      expect(automationRunErrorText(run({ error }), t)).toBe(error)
    }
    expect(automationRunErrorText(run({ error: STORED, errorCode: 'someNewerCode' }), t)).toBe(
      STORED
    )
    expect(automationRunErrorText(run({ error: null }), t)).toBeNull()
  })
})
