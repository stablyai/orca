import { describe, expect, it } from 'vitest'
import { evaluateAgentStateRules } from '../../agent-state-rules/agent-state-rules-engine'
import { findAntigravityComposerIndex } from '../../agent-state-rules/antigravity-text-composer'
import { readAntigravityComposerDraftFromLines } from '../input/agent-composer-draft-reader'
import { hasAntigravityUnexpectedComposerText } from './launch-unexpected-composer-text'

// agy 1.6.0 with `usageIndicators: ["context"]`, read at 120 and 18 columns (#73233).
const SPLASH = [
  'Antigravity CLI 1.6.0',
  'user@example.com (Google AI Ultra)',
  'Gemini Neon (High)',
  '~/repo'
]
const WIDE = {
  top: '─'.repeat(120),
  placeholder: '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
  bottom: `${'─'.repeat(110)} ctx 0% ──`,
  footer: `? for shortcuts${' '.repeat(80)}auto · Gemini Neon · high`
}
const NARROW = {
  top: '─'.repeat(18),
  placeholder: '> Auto mode: e...',
  bottom: `${'─'.repeat(8)} ctx 0% ──`,
  footer: '? for shortcuts'
}

describe('Antigravity composer with a context usage label on its bottom divider', () => {
  it.each([
    ['120 columns', WIDE],
    ['18 columns', NARROW]
  ])('reads the idle composer at %s and still holds a draft', (_width, screen) => {
    const idle = [...SPLASH, screen.top, screen.placeholder, screen.bottom, screen.footer]
    const draft = [...SPLASH, screen.top, '> fix the bug', screen.bottom, screen.footer]

    expect(evaluateAgentStateRules('antigravity', { readScreenLines: () => idle })).toMatchObject({
      state: 'idle',
      ruleId: 'composer_ready'
    })
    expect(findAntigravityComposerIndex(idle.join('\n').toLowerCase())).not.toBeNull()
    expect(hasAntigravityUnexpectedComposerText(idle)).toBe(false)

    expect(evaluateAgentStateRules('antigravity', { readScreenLines: () => draft })).toMatchObject({
      state: 'hold'
    })
    expect(hasAntigravityUnexpectedComposerText(draft)).toBe(true)
    expect(readAntigravityComposerDraftFromLines(draft)).toBe('fix the bug')
  })
})
