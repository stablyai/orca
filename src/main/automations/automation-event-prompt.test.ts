import { describe, expect, it } from 'vitest'
import { automationDeadlinePrompt } from './automation-event-prompt'

describe('automationDeadlinePrompt', () => {
  it('sends a slash command exactly as written', () => {
    expect(automationDeadlinePrompt('/goal clear', Date.UTC(2026, 11, 1), false)).toBe(
      '/goal clear'
    )
  })

  it('still tells a plain prompt the time it was asked to act at', () => {
    expect(automationDeadlinePrompt('Check the build', Date.UTC(2026, 11, 1), false)).toBe(
      'Check the build\n\n[Orca: it is 2026-12-01T00:00:00.000Z, the time you were asked to act at. This is the only run.]'
    )
  })
})
