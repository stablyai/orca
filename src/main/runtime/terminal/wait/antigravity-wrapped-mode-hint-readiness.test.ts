import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { antigravityComposerHoldsDraft } from '../../../../shared/terminal/input/antigravity-composer'
import { evaluateAgentStateRules } from '../../agent-state-rules/agent-state-rules-engine'
import { findAntigravityComposerIndex } from '../../agent-state-rules/antigravity-text-composer'
import { providerVisibleScreenHasComposerDraft } from '../input/agent-composer-draft-reader'
import { hasAntigravityAnnouncementBanner } from './antigravity-readiness-screen'

const LONG_MODE_HINT = '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)'
const ACCEPT_EDITS_MODE_HINT = '> Accept-edits mode: file edits auto-approved (shift+tab to cycle)'
const PLAN_MODE_HINT = '> Plan mode: research & plan only (shift+tab to cycle)'
const REQUEST_REVIEW_MODE_HINT =
  '> Request-review mode: file edits need approval (shift+tab to cycle)'
const BEST_OF_N_MODE_HINT =
  '> Best-of-N mode: parallel arms, /model to pick models (shift+tab to cycle)'
const WRAPPED_DRAFT = '> Dark mode: update the colors of the settings screen and check the contrast'
const CYCLE_NAMED_DRAFT = '> Dark mode: fix the help dialog for the shortcut (shift+tab to cycle)'
const LISTED_MODE_CYCLE_DRAFT =
  '> Auto mode: fix the help dialog for the shortcut (shift+tab to cycle)'

describe('Antigravity narrow-pane wrapped mode-hint rules, banners, and drafts', () => {
  const readDraft = async (
    cols: number,
    composer: string,
    footer: string,
    cursorCol: number
  ): Promise<boolean> => {
    const em = new HeadlessEmulator({ cols, rows: 24, scrollback: 200 })
    try {
      const divider = '─'.repeat(cols)
      await em.write(
        `\x1b[2J\x1b[H${[divider, composer, divider, footer].join('\r\n')}\x1b[2;${cursorCol}H`
      )
      const ctx = em.getCursorLineContext()
      expect(ctx).not.toBeNull()
      return antigravityComposerHoldsDraft(ctx!)
    } finally {
      em.dispose()
    }
  }

  it('matches 20-col 4-row wrapped mode placeholders with ? for shortcuts while holding drafts, busy tips, pickers, and banners', async () => {
    const rule20 = '─'.repeat(20)
    const rule60 = '─'.repeat(60)
    const rule = (lines: readonly string[]) =>
      evaluateAgentStateRules('antigravity', { readScreenLines: () => lines })

    // 20-col minimum viewport wraps Auto mode onto 4 rows; 24-col wraps onto 3 rows with stacked statusLine.
    expect(
      rule([
        rule20,
        '> Auto mode: edits &',
        'safe commands auto-',
        'approved (shift+tab',
        'to cycle)',
        rule20,
        '? for shortcuts'
      ])
    ).toMatchObject({ state: 'idle', ruleId: 'composer_ready_wrapped_mode_hint' })

    expect(
      rule([
        rule20,
        '> accept-edits mode:',
        'file edits auto-',
        'approved (shift+tab',
        'to cycle)',
        rule20,
        '? for shortcuts'
      ])
    ).toMatchObject({ state: 'idle', ruleId: 'composer_ready_wrapped_mode_hint' })

    expect(
      rule([
        rule20,
        '> request-review',
        'mode: file edits',
        'need approval',
        '(shift+tab to cycle)',
        rule20,
        '? for shortcuts'
      ])
    ).toMatchObject({ state: 'idle', ruleId: 'composer_ready_wrapped_mode_hint' })

    expect(
      rule([
        rule20,
        '> request-review mod',
        'e: file edits need a',
        'pproval (shift+tab t',
        'o cycle)',
        rule20,
        '? for shortcuts'
      ])
    ).toMatchObject({ state: 'idle', ruleId: 'composer_ready_wrapped_mode_hint_split_cycle' })

    expect(
      rule([
        rule60,
        '> Accept-edits mode: file edits auto-approved (shift+tab to',
        'cycle)',
        rule60,
        '? for shortcuts'
      ])
    ).toMatchObject({ state: 'idle', ruleId: 'composer_ready_wrapped_mode_hint_split_cycle_2row' })

    expect(
      rule([
        '─'.repeat(24),
        '> Auto mode: edits & saf',
        'e commands auto-approved',
        '(shift+tab to cycle)',
        '─'.repeat(24),
        '? for shortcuts',
        '📁 orca · main'
      ])
    ).toMatchObject({ state: 'idle', ruleId: 'composer_ready_wrapped_mode_hint' })

    // Wrapped and single-row user drafts (including listed mode prefixes with `(shift+tab to cycle)`), busy spinner + Tip, picker footers, and bare `>` continuations must hold.
    for (const screen of [
      [rule60, '>', 'second draft line', rule60, '? for shortcuts'],
      [rule60, '> Auto mode: fix the login bug in auth.ts', rule60, '? for shortcuts'],
      [rule20, '> Auto mode: update', 'the settings)', rule20, '? for shortcuts'],
      [rule20, '> Auto mode: update (', ')', rule20, '? for shortcuts'],
      [rule20, '> Auto mode: fix (ex', 'ample)', rule20, '? for shortcuts'],
      [
        rule20,
        '> Auto mode: fix the',
        'help dialog for the',
        'shortcut (shift+tab',
        'to cycle)',
        rule20,
        '? for shortcuts'
      ],
      [
        rule60,
        '> Auto mode: my custom draft mentioning (shift+tab to',
        'cycle)',
        rule60,
        '? for shortcuts'
      ],
      [
        rule20,
        '> request-review',
        'mode: my custom',
        'draft (shift+tab',
        'to cycle)',
        rule20,
        '? for shortcuts'
      ],
      [
        rule20,
        '> Dark mode: fix the',
        'help dialog for the',
        'shortcut (shift+tab',
        'to cycle)',
        rule20,
        '? for shortcuts'
      ],
      [
        rule60,
        '> Dark mode: update the colors of the settings screen and',
        'check the contrast',
        rule60,
        '📁 orca · main'
      ],
      [
        rule60,
        '> Dark mode: update the colors of the settings screen and',
        'check the contrast',
        rule60,
        'auto · Gemini 4 Neon · high · 1 task(s) · /tasks'
      ],
      [
        '⣷ Generating...',
        '└ Tip: In request-review mode, file edits need approval.',
        rule60,
        '> Auto mode: edits & safe commands auto-approved (shift+tab',
        'to cycle)',
        rule60,
        '📁 orca · main'
      ],
      [
        rule60,
        '> Auto mode: edits & safe commands auto-approved (shift+tab',
        'to cycle)',
        rule60,
        '↑/↓ Navigate · enter Select · tab Complete'
      ]
    ]) {
      expect(rule(screen)).toMatchObject({ state: 'hold', ruleId: 'composer_not_shown' })
    }

    // Announcement banner directly above a 20-col 4-row wrapped placeholder holds rules and triggers banner detection.
    const wrappedBanner20 = [
      '┃ esc to dismiss',
      rule20,
      '> Auto mode: edits &',
      'safe commands auto-',
      'approved (shift+tab',
      'to cycle)',
      rule20,
      '? for shortcuts'
    ]
    expect(rule(wrappedBanner20)).toMatchObject({ state: 'hold', ruleId: 'composer_not_shown' })
    expect(hasAntigravityAnnouncementBanner(wrappedBanner20)).toBe(true)

    const requestReviewBanner20 = [
      '┃ esc to dismiss',
      rule20,
      '> request-review',
      'mode: file edits',
      'need approval',
      '(shift+tab to cycle)',
      rule20,
      '? for shortcuts'
    ]
    expect(rule(requestReviewBanner20)).toMatchObject({
      state: 'hold',
      ruleId: 'composer_not_shown'
    })
    expect(hasAntigravityAnnouncementBanner(requestReviewBanner20)).toBe(true)

    const requestReviewHardWrapBanner20 = [
      '┃ esc to dismiss',
      rule20,
      '> request-review mod',
      'e: file edits need a',
      'pproval (shift+tab t',
      'o cycle)',
      rule20,
      '? for shortcuts'
    ]
    expect(hasAntigravityAnnouncementBanner(requestReviewHardWrapBanner20)).toBe(true)

    expect(
      hasAntigravityAnnouncementBanner([
        '┃ esc to dismiss',
        rule20,
        '> Auto mode: update',
        'the settings)',
        rule20,
        '? for shortcuts'
      ])
    ).toBe(false)

    // Draft detector: 20-col 4-row un-dimmed mode placeholder with cursor at `>` is not a draft;
    // a wrapped mode-prefixed user draft is a draft both mid-text and when recalled back to col 3.
    expect(await readDraft(20, LONG_MODE_HINT, '? for shortcuts', 3)).toBe(false)
    expect(await readDraft(20, ACCEPT_EDITS_MODE_HINT, '? for shortcuts', 3)).toBe(false)
    expect(await readDraft(20, PLAN_MODE_HINT, '? for shortcuts', 3)).toBe(false)
    expect(await readDraft(20, REQUEST_REVIEW_MODE_HINT, '? for shortcuts', 3)).toBe(false)
    expect(await readDraft(20, BEST_OF_N_MODE_HINT, '? for shortcuts', 3)).toBe(false)
    expect(await readDraft(60, WRAPPED_DRAFT, '📁 orca · main', 12)).toBe(true)
    expect(await readDraft(60, WRAPPED_DRAFT, 'auto · Gemini 4 Neon · high', 3)).toBe(true)
    expect(await readDraft(20, CYCLE_NAMED_DRAFT, '? for shortcuts', 3)).toBe(true)
    expect(await readDraft(20, LISTED_MODE_CYCLE_DRAFT, '? for shortcuts', 3)).toBe(true)

    // Text-tail fallback: wrapped official placeholder matches; wrapped, trailing-row, and single-row drafts return null.
    const wrappedTail = (body: readonly string[]) =>
      ['Antigravity CLI 1.5.24', '~/repo', ...body, '? for shortcuts'].join('\n').toLowerCase()
    expect(
      findAntigravityComposerIndex(
        wrappedTail([
          '> Auto mode: edits &',
          'safe commands auto-',
          'approved (shift+tab',
          'to cycle)'
        ])
      )
    ).not.toBeNull()
    expect(
      findAntigravityComposerIndex(
        wrappedTail([
          rule20,
          '> Auto mode: edits &',
          'safe commands auto-',
          'approved (shift+tab',
          'to cycle)',
          rule20
        ])
      )
    ).not.toBeNull()
    expect(
      findAntigravityComposerIndex(
        [
          'Antigravity CLI 1.5.24',
          '> Auto mode: edits &',
          'safe commands auto-',
          'approved (shift+tab',
          'to cycle)',
          '~/finish this change',
          '? for shortcuts'
        ]
          .join('\n')
          .toLowerCase()
      )
    ).toBeNull()
    expect(
      findAntigravityComposerIndex(
        wrappedTail([
          rule20,
          '> Auto mode: edits &',
          'safe commands auto-',
          'approved (shift+tab',
          'to cycle)',
          '~/finish this change',
          rule20
        ])
      )
    ).toBeNull()
    expect(
      findAntigravityComposerIndex(
        wrappedTail([
          '> Auto mode: fix the',
          'help dialog for the',
          'shortcut (shift+tab',
          'to cycle)'
        ])
      )
    ).toBeNull()
    expect(
      findAntigravityComposerIndex(wrappedTail(['> Auto mode: fix the login bug in auth.ts']))
    ).toBeNull()
  })

  // agy 1.5.27 ellipsizes the placeholder onto one row instead of wrapping it (#61853).
  it('treats the single-row ellipsized mode placeholder as an idle composer, not a draft', async () => {
    const rule = (cols: number) => '─'.repeat(cols)
    const footer = '? for shortcuts             auto · Gemini 4 Neon · medium'
    const screen = (cols: number, body: string) => [rule(cols), body, rule(cols), footer]
    const truncated = [
      [57, '> Auto mode: edits & safe commands auto-approved (shi...'],
      [66, '> Auto mode: edits & safe commands auto-approved (shift+tab to...'],
      [30, '> Auto mode: edits & safe ...'],
      [25, '> Accept-edits mode: ...'],
      [20, '> Plan mode: res...'],
      [22, '> Accept-edits mod...'],
      [20, '> Accept-edits m...']
    ] as const
    const drafts = [
      [57, '> Auto mode: fix the login bug in auth.ts and then...'],
      [57, '> plan...'],
      [57, '> Auto mode: edits & safe commands auto-approved (shi...', 'more']
    ] as const

    for (const [cols, body] of truncated) {
      expect(
        evaluateAgentStateRules('antigravity', { readScreenLines: () => screen(cols, body) })
      ).toMatchObject({ state: 'idle', ruleId: 'composer_ready' })
      expect(providerVisibleScreenHasComposerDraft({ lines: screen(cols, body) }, true, true)).toBe(
        false
      )
      expect(
        findAntigravityComposerIndex(
          ['Antigravity CLI 1.5.27', '~', ...screen(cols, body)].join('\n').toLowerCase()
        )
      ).not.toBeNull()
    }
    for (const [cols, ...body] of drafts) {
      const lines = [rule(cols), ...body, rule(cols), footer]
      expect(
        evaluateAgentStateRules('antigravity', { readScreenLines: () => lines })
      ).toMatchObject({ state: 'hold', ruleId: 'composer_not_shown' })
      expect(providerVisibleScreenHasComposerDraft({ lines }, true, true)).toBe(true)
    }

    // agy paints the placeholder in bright black (SGR 90), not dim, so it reaches typedRows.
    const placeholder = truncated[0][1]
    const sgrPlaceholder = `\x1b[94m>\x1b[39m \x1b[90m${placeholder.slice(2)}\x1b[39m`
    expect(await readDraft(57, sgrPlaceholder, footer, 3)).toBe(false)
    expect(await readDraft(57, drafts[0][1], footer, 3)).toBe(true)
    expect(await readDraft(57, placeholder, footer, 57)).toBe(true)
  })
})
