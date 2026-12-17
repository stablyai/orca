import { describe, expect, it } from 'vitest'
import { lastCopilotModelChange } from './copilot-session-model'

describe('lastCopilotModelChange', () => {
  it('returns the newest model change and skips a torn trailing line', () => {
    const events = [
      '{"type":"session.model_change","data":{"newModel":"auto"}}',
      '{"type":"session.auto_mode_resolved","data":{"chosenModel":"mai-code-2-flash"}}',
      '{"type":"session.model_change","data":{"newModel":"gpt-4.1"}}',
      '{"type":"session.model_change","data":{"newMo'
    ].join('\n')
    expect(lastCopilotModelChange(events)).toBe('gpt-4.1')
    expect(lastCopilotModelChange('{"type":"session.start","data":{}}')).toBeUndefined()
  })
})
