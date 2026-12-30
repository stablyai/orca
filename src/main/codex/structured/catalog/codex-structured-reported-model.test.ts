import { describe, expect, it } from 'vitest'
import { CodexAppliedSettings } from './codex-structured-applied-settings'
import { codexDispatchReportedModel } from './codex-structured-reported-model'

function session(model: string) {
  const appliedSettings = new CodexAppliedSettings()
  appliedSettings.observe({ model, effort: null })
  const appliedTurnOptions: Readonly<Record<string, string>> = { model }
  return { appliedSettings, appliedTurnOptions }
}

describe('the model a Codex send leaves reported', () => {
  it('stands when the send runs the same model', () => {
    const codex = session('gpt-a')
    const read = codexDispatchReportedModel(codex)
    codex.appliedTurnOptions = { model: 'gpt-a', effort: 'high' }
    expect(read()).toBe('gpt-a')
  })

  it('is withdrawn by a switch Codex has not reported, never replaced by the pick', () => {
    const codex = session('gpt-a')
    const read = codexDispatchReportedModel(codex)
    codex.appliedTurnOptions = { model: 'gpt-b' }
    expect(read()).toBe('default')
  })

  it('is what Codex named when it answered a switch with another model', () => {
    const codex = session('gpt-a')
    const read = codexDispatchReportedModel(codex)
    codex.appliedTurnOptions = { model: 'gpt-b' }
    codex.appliedSettings.observe({ model: 'gpt-b-rerouted', effort: null })
    expect(read()).toBe('gpt-b-rerouted')
    // The next send on that pick does not doubt it.
    expect(codexDispatchReportedModel(codex)()).toBe('gpt-b-rerouted')
  })
})
