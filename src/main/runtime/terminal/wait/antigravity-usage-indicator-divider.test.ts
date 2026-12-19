import { describe, expect, it } from 'vitest'
import { evaluateAgentStateRules } from '../../agent-state-rules/agent-state-rules-engine'
import { findAntigravityComposerIndex } from '../../agent-state-rules/antigravity-text-composer'
import { readAntigravityComposerDraftFromLines } from '../input/agent-composer-draft-reader'
import {
  hasAntigravityInteractiveDialog,
  parseAntigravityPermissionPrompt
} from './antigravity-permission-prompt'
import { hasAntigravityUnexpectedComposerText } from './launch-unexpected-composer-text'

// agy 1.5.32/1.6.0 with `usageIndicators: ["context"]` (`ctx 0%`, `ctx 100%`, and 1.5.28-1.5.29 `ctx 420k/1M`).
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
const NARROW_FULL = {
  top: '─'.repeat(20),
  placeholder: '> Auto mode: edi...',
  bottom: `${'─'.repeat(8)} ctx 100% ──`,
  footer: '? for shortcuts'
}
const TOKEN_RATIO = {
  top: '─'.repeat(40),
  placeholder: '> Auto mode: edits & safe commands...',
  bottom: `${'─'.repeat(25)} ctx 420k/1M ──`,
  footer: '? for shortcuts'
}

describe('Antigravity composer with a context usage label on its bottom divider', () => {
  it.each([
    ['120 columns', WIDE],
    ['18 columns (ctx 0%)', NARROW],
    ['20 columns (ctx 100%)', NARROW_FULL],
    ['token-ratio format (1.5.28-1.5.29)', TOKEN_RATIO]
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

  it('rejects prose ctx lines so draft content cannot masquerade as the bottom composer border', () => {
    const proseBorder = '──────── ctx hello world ──'
    const multilineDraft = [
      ...SPLASH,
      WIDE.top,
      '>',
      proseBorder,
      'keep this draft',
      WIDE.bottom,
      WIDE.footer
    ]
    const fakeIdle = [...SPLASH, WIDE.top, '>', proseBorder, WIDE.footer]

    expect(readAntigravityComposerDraftFromLines(multilineDraft)).toBe(
      `${proseBorder}\nkeep this draft`
    )
    expect(
      evaluateAgentStateRules('antigravity', { readScreenLines: () => multilineDraft })
    ).toMatchObject({ state: 'hold', ruleId: 'composer_not_shown' })
    expect(
      evaluateAgentStateRules('antigravity', { readScreenLines: () => fakeIdle })
    ).toMatchObject({ state: 'hold', ruleId: 'composer_not_shown' })
  })

  it('excludes agy built-in footers with quota/reset/tasks/needs-you suffixes from custom statusLine idle matching', () => {
    const builtInFooters = [
      ['auto · Gemini Neon · high · ▄ 42%'],
      ['auto · Gemini Neon · high · resets 4d'],
      ['auto · Gemini Neon · high · ▄ 41%(4d)'],
      ['Gemini Neon · high · ▄ 41%(4d)'],
      ['accept-edits · Gemini Neon · high · ▄ 41%(4d) · 1 task(s) · /tasks'],
      ['Gemini 3.8 Flash · low · 2 task(s) · /tasks'],
      ['auto · Gemini Neon · high · 1 needs you'],
      ['auto · Gemini Neon · high · ▄ 41%(4d)', '📁 orca · main']
    ]
    for (const footerRows of builtInFooters) {
      const screen = [...SPLASH, WIDE.top, '>', WIDE.bottom, ...footerRows]
      expect(
        evaluateAgentStateRules('antigravity', { readScreenLines: () => screen }),
        footerRows.join(' | ')
      ).toMatchObject({ state: 'hold', ruleId: 'composer_not_shown' })
    }

    const customStatusRows = [
      '📁 orca · main',
      'repo · main · none',
      'Gemini Neon · high · branch: main',
      'Gemini Neon · high · 42% context'
    ]
    for (const row of customStatusRows) {
      const screen = [...SPLASH, WIDE.top, WIDE.placeholder, WIDE.bottom, row]
      expect(
        evaluateAgentStateRules('antigravity', { readScreenLines: () => screen }),
        row
      ).toMatchObject({ state: 'idle', ruleId: 'composer_ready_custom_status_line' })
    }
  })

  it('treats ctx-labeled dividers as rules when rejecting stale or divider-titled permission prompts', () => {
    const staleAboveCtxDivider = [
      'Command',
      '────────────────────────────────────────',
      'Requesting permission for:',
      '   echo hi',
      'Run this command?',
      '> 1. Yes, run command',
      '  2. No, cancel',
      '  ↑/↓ Navigate',
      '──────────────────────── ctx 0% ──',
      'CUSTOM_STATUS'
    ]
    expect(parseAntigravityPermissionPrompt(staleAboveCtxDivider)).toBeNull()
    expect(hasAntigravityInteractiveDialog(staleAboveCtxDivider)).toBe(false)

    const dividerAsTitle = [
      '──────────────────────── ctx 0% ──',
      '> 1. Yes, proceed',
      '  2. No, cancel',
      '  ↑/↓ Navigate · enter Select'
    ]
    expect(hasAntigravityInteractiveDialog(dividerAsTitle)).toBe(false)
  })
})
