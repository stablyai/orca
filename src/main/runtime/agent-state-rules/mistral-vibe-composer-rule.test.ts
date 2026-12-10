import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { evaluateAgentStateRules } from './agent-state-rules-engine'
import { evaluateTuiIdle } from '../terminal/wait/tui-idle-evidence'

// Vibe 3.2.1 screens as Orca reads them (blank rows dropped), from mistral-vibe's client-e2e goldens.
const TOP = `${'─'.repeat(76)} mistral-medium-3.5[medium] · accept edits ─`
const BOTTOM = '─'.repeat(120)
const FOOTER = `← sessions · ~/repo${' '.repeat(80)}ctx        0/600k`
const COMPOSER = [TOP, '>', BOTTOM, FOOTER]
const BANNER = [
  '  ⡠⣒⠄  ⡔⢄⠔⡄   Mistral Vibe v3.2.1',
  ' ⢸⠸⣀⡔⢉⠱⣃⡢⣂⡣   mistral-medium-3.5[medium]',
  '  ⠉⠒⠣⠤⠵⠤⠬⠮⠆   Type /help for more information'
]

function verdict(lines: readonly string[]) {
  return evaluateAgentStateRules('mistral-vibe', { readScreenLines: () => lines })
}

describe('Mistral Vibe composer rule (#56911)', () => {
  it.each([
    ['the startup banner', [...BANNER, ...COMPOSER]],
    [
      'the release-notes box after an update',
      [
        ...BANNER,
        '┌─ Release notes ──────┐',
        '│ v3.2.1               │',
        '└──────────────────────┘',
        ...COMPOSER
      ]
    ],
    ['a turn that ended', ['  All green.', TOP, '>', BOTTOM, '~/repo   ctx ▁ 4%']],
    ['completed output mentioning Ctrl+C', [...BANNER, 'Ctrl+C to stop the server.', ...COMPOSER]],
    ['completed compaction', [...BANNER, '✓ Compaction completed.', ...COMPOSER]],
    [
      'a 48-column pane',
      [
        `${'─'.repeat(3)} mistral-medium-3.5[medium] · accept edits ─`,
        '>',
        '─'.repeat(48),
        '~/repo   ctx ▁ 4%'
      ]
    ],
    ['a scheduled loop chip', [...BANNER, '◷ loop in 4m', ...COMPOSER]],
    ['mouse capture off', [...BANNER, TOP, '>', `${'─'.repeat(102)} Ctrl+X navigate ─`, FOOTER]]
  ])('reads %s as idle without waiting for quiet', (_name, lines) => {
    expect(verdict(lines)).toEqual({
      ruleId: 'composer_ready',
      state: 'idle',
      strength: 'strong',
      requiresQuiet: false
    })
  })

  it.each([
    ['starting', [...BANNER, '⠋⠁ Initializing… ', ...COMPOSER]],
    ['generating', ['⏵ Ran pytest', ' ⡇ Generating… (12s Esc/Ctrl+C to interrupt)', ...COMPOSER]],
    ['waiting on subagents', ['◷ Waiting for 2 subagents… (8s Ctrl+C to interrupt)', ...COMPOSER]],
    ['waiting, shrunk beside a loop chip', ['◷ Waiting…          ◷ loop in 4m', ...COMPOSER]],
    ['speaking a summary', ['▂▅▇ speaking Esc/Ctrl+C to stop          ◷ loop in 4m', ...COMPOSER]],
    [
      'its app server crashed',
      [...BANNER, '  App server closed unexpectedly. Press Ctrl+C to exit.', ...COMPOSER]
    ]
  ])('does not read the composer as idle while %s', (_name, lines) => {
    expect(verdict(lines)).toBeNull()
  })

  it.each(['■', '□'])('holds the empty composer during the %s phase of compaction', (glyph) => {
    expect(
      verdict([...BANNER, `${glyph} Compacting conversation history...`, ...COMPOSER])
    ).toEqual({
      ruleId: 'compaction_in_progress',
      state: 'hold'
    })
  })
})

describe('Mistral Vibe tui-idle ranking (#56911)', () => {
  // Why: evaluateTuiIdle ages the status, output, and title clocks against Date.now(); pin it so
  // "fresh" and "stale" are fixed offsets instead of depending on how fast the test runs.
  const NOW = 1_700_000_000_000

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['a fresh first-party working status', null, NOW],
    ['a recorded working status beside a stale first-party one', 'working' as const, 0]
  ])('lets %s outrank positive composer evidence', (_name, lastAgentStatus, updatedAt) => {
    const ranked = evaluateTuiIdle({
      record: { lastAgentStatus, lastOutputAt: NOW, lastOscTitle: 'Vibe' },
      readTailBlockedReason: () => null,
      readPositiveBodyEvidence: () => true,
      readQuietReadyBodyEvidence: () => false,
      readAgentRuleVerdict: () => null,
      readScreenInputVeto: () => false,
      readProgramSignInWaitScreen: () => false,
      titleObservedAtEpochMs: NOW,
      agent: 'mistral-vibe',
      firstPartyStatus: { state: 'working', updatedAt },
      quiescenceMs: 500
    })
    expect(ranked).toEqual({ kind: 'working' })
  })
})
