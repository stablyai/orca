import { expect, it } from 'vitest'
import { readClaudeSettingsApplied } from './claude-structured-session-options'

function settings(effective: Record<string, unknown>, applied: Record<string, unknown>) {
  return { effective, applied }
}

it('keeps the configured window selector when the CLI resolves it to a plain model id', () => {
  expect(
    readClaudeSettingsApplied(
      settings({ model: 'opus[1m]' }, { model: 'claude-opus-5-5', effort: 'medium' })
    )
  ).toEqual({ model: 'opus[1m]', effort: 'medium' })
  expect(
    readClaudeSettingsApplied(
      settings({ model: 'claude-opus-5-5[1m]' }, { model: 'claude-opus-5-5' })
    )
  ).toEqual({ model: 'claude-opus-5-5[1m]' })
})

it('keeps the CLI resolved model for an env override, plain selector or missing effective model', () => {
  expect(
    readClaudeSettingsApplied(
      settings({ model: 'opus[1m]' }, { model: 'claude-sonnet-5-5', effort: 'medium' })
    )
  ).toEqual({ model: 'claude-sonnet-5-5', effort: 'medium' })
  expect(
    readClaudeSettingsApplied(
      settings({ model: 'opus' }, { model: 'claude-opus-5-5', effort: 'medium' })
    )
  ).toEqual({ model: 'claude-opus-5-5', effort: 'medium' })
  expect(readClaudeSettingsApplied(settings({}, { model: 'claude-opus-5-5' }))).toEqual({
    model: 'claude-opus-5-5'
  })
})
