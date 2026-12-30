import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  computeTerminalTailWaitState,
  tailGainedNewerBlockedReason,
  type TerminalTailWaitState
} from './terminal-wait-tail-state'
import { createTerminalLineRing } from '../output/tail/terminal-line-ring'
import { normalizeTerminalChunk } from '../output/terminal-ansi-normalization'
import { appendNormalizedToTailBuffer } from '../output/tail/terminal-tail-buffer'
import { readPastedPromptSubmitHold } from '../input/agent-prompt-submit-hold'
import { liveTextClearingBlockedTail } from './blocked-tail-screen-clear'

const FIXTURES_DIR = join(process.cwd(), 'src/main/runtime/__fixtures__')
const TRUST_DIALOG = readFileSync(
  join(FIXTURES_DIR, 'antigravity-dialog-trust-workspace.txt'),
  'utf8'
)
// Strip the trailing exit sequence from the captured ready session so the composer stays painted.
const READY_COMPOSER_RAW = readFileSync(
  join(FIXTURES_DIR, 'antigravity-ready-account-info-hidden.txt'),
  'utf8'
)
  .split(/\r?\n/)
  .slice(0, 11)
  .join('\r\n')
const READY_COMPOSER_TAIL = '\x1b[>4m\x1b[=0;1u'
const READY_COMPOSER = READY_COMPOSER_RAW.endsWith(READY_COMPOSER_TAIL)
  ? READY_COMPOSER_RAW.slice(0, -READY_COMPOSER_TAIL.length)
  : READY_COMPOSER_RAW
const PASTE_ECHO =
  '\x1b[?25l[Pasted text #1 +5 lines]\r\n\x1b[90m────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────\x1b[m\r\n\x1b[90m? for shortcuts\x1b[m\x1b[2A\x1b[28C\x1b[?25h'

describe('stale trust-dialog detection across rendered screen and prompt send (#55072)', () => {
  it('never re-stamps an already-dismissed trust dialog on paste, but still stamps a genuinely newer dialog', () => {
    let ring = createTerminalLineRing({ trackSentinels: true })
    let partial: ReturnType<typeof appendNormalizedToTailBuffer>['partialLine'] = ''
    let pending = ''
    let cursor: ReturnType<typeof appendNormalizedToTailBuffer>['redrawCursor'] = null
    let prev: TerminalTailWaitState = { waitText: '', signal: null, fromTail: false }

    const feed = (chunk: string) => {
      const norm = normalizeTerminalChunk(chunk, pending)
      pending = norm.pendingAnsi
      const next = appendNormalizedToTailBuffer(
        ring,
        partial,
        norm.text,
        cursor,
        norm.hasVerticalControl
      )
      ring = next.lines
      partial = next.partialLine
      cursor = next.redrawCursor
      const state = computeTerminalTailWaitState(ring, partial, () => '')
      const gained = tailGainedNewerBlockedReason(prev, state, norm.text)
      prev = state
      return { state, gained }
    }

    expect(feed(TRUST_DIALOG).gained).toBe(true)
    expect(feed(READY_COMPOSER)).toMatchObject({ state: { signal: null }, gained: false })
    // Uncovering the old trust dialog when paste overwrites `>` must not trigger a new permission observation.
    expect(feed(PASTE_ECHO).gained).toBe(false)
    // A genuinely new permission prompt arriving afterwards must still trigger.
    expect(feed('\r\nPermission required\r\nAllow once  Reject\r\n').gained).toBe(true)
  })
})

const QUOTE = 'The CLI asks "Do you trust this folder?" before it starts.'
const RULE = '─'.repeat(80)
const BRIEF = Array.from({ length: 40 }, (_, index) => `Step ${index} of the brief.`).join('\n')
const PASTED = { prompt: BRIEF, leadLine: undefined, workerBrief: true } as const

const AGENT_SCREENS = [
  {
    agent: 'codex',
    composer: (text: string) => [
      `› ${text || 'Ask Codex to do anything'}`,
      '  gpt-5.6 high · ~/repo'
    ],
    held: `[Pasted Content ${BRIEF.length} chars]`,
    // Codex's own approval_modal_exec snapshot.
    dialog: [
      '  Would you like to run the following command?',
      '  $ echo hello world',
      '› 1. Yes, proceed (y)',
      "  2. Yes, and don't ask again for commands that start with `echo hello world` (p)",
      '  3. No, and tell Codex what to do differently (esc)',
      '  Press enter to confirm or esc to cancel'
    ]
  },
  {
    agent: 'antigravity',
    composer: (text: string) => [
      RULE,
      `> ${text}`,
      RULE,
      '? for shortcuts      Gemini 4 Neon · high'
    ],
    held: '[Pasted text #1 +39 lines]',
    // Captured live from Antigravity CLI 1.5.22.
    dialog: [
      'Command',
      RULE,
      'Requesting permission for:',
      '   curl -sI https://example.com | head -n 1',
      'Run this command?',
      '> 1. Yes, run command',
      '  2. No, cancel',
      '  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command',
      'esc to cancel                                  accept-edits · Gemini 4 Neon · high'
    ]
  },
  {
    agent: 'mistral-vibe',
    composer: (text: string) => [
      `${'─'.repeat(60)} mistral-medium-3.5[medium] ─`,
      `> ${text}`,
      RULE,
      '~/repo                              ctx   0/600k'
    ],
    held: `[Pasted ${BRIEF.length} characters]`,
    // Vibe's own client-e2e tool_approval golden.
    dialog: [
      'Waiting for approval to run bash … (3s)',
      `┌${RULE}┐`,
      '│ Permission for the bash tool (commands matching `printf *`)',
      '│ › 1. Allow once',
      '│   2. Allow for remainder of this session',
      '│   4. Deny',
      '│ ↑↓/jk navigate  Enter select  Esc reject',
      `└${RULE}┘`,
      '~/repo                              ctx   0/600k'
    ]
  }
] as const

describe.each(AGENT_SCREENS)(
  'dialog wording quoted above the $agent composer (#56830)',
  ({ agent, composer, held, dialog }) => {
    const clears = (lines: string[]) =>
      liveTextClearingBlockedTail(agent, { lines, alternateScreen: false }, QUOTE)
    const holdOn = (lines: string[], composerDraft?: string) =>
      readPastedPromptSubmitHold(agent, { lines, composerDraft }, PASTED, 'none', true)

    it('clears the block only while the composer is live below it', () => {
      expect(clears([QUOTE, ...composer('')])).not.toMatch(/do you trust/i)
      expect(clears([QUOTE, ...dialog])).toBeNull()
      expect(clears([...composer(''), QUOTE, ...dialog])).toBeNull()
    })

    it('lets Enter through only to the composer that holds the brief', () => {
      // The projection blanks a Codex draft and reports it apart; the `>` composers stay as painted.
      const shown = agent === 'codex' ? ['›', '  gpt-5.6 high · ~/repo'] : composer(held)
      const draft = agent === 'codex' ? held : undefined
      expect(holdOn([QUOTE, ...shown], draft)).toBeNull()
      expect(holdOn([QUOTE, ...composer('my own words')])).toBe('agent-trust-workspace')
      expect(holdOn([QUOTE, ...dialog])).not.toBeNull()
      const looseBorder = ['─ notes', ...composer(held).slice(1)]
      expect(holdOn([QUOTE, ...looseBorder])).toBe('agent-trust-workspace')
    })
  }
)
