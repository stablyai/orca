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

  it('stays withdrawn over later sends and picks until Codex reports again', () => {
    const codex = session('gpt-a')
    const send = (model: string, report?: string): string => {
      const read = codexDispatchReportedModel(codex)
      codex.appliedTurnOptions = { model }
      if (report) {
        codex.appliedSettings.observe({ model: report, effort: null })
      }
      return read()
    }
    expect(send('gpt-b')).toBe('default')
    expect(send('gpt-b')).toBe('default')
    expect(send('gpt-c')).toBe('default')
    expect(send('gpt-a')).toBe('default')
    // The same name as before the withdrawal is still a new report.
    expect(send('gpt-a', 'gpt-a')).toBe('gpt-a')
    expect(send('gpt-a')).toBe('gpt-a')
    expect(send('gpt-b')).toBe('default')
    codex.appliedSettings.observe({ model: 'gpt-a', effort: null })
    expect(send('gpt-b')).toBe('gpt-a')
  })
})
