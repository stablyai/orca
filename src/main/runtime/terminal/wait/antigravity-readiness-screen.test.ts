import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import { visibleNonBlankTerminalLines } from '../output/tail/terminal-tail-read'
import {
  parseAgentStateRuleFiles,
  RAW_BUNDLED_AGENT_STATE_RULE_FILES
} from '../../agent-state-rules/agent-state-rules-catalog'
import { evaluateAgentStateRules } from '../../agent-state-rules/agent-state-rules-engine'
import {
  hasAntigravityAnnouncementBanner,
  isAntigravityScreenInputVeto,
  isAntigravitySigningInScreen
} from './antigravity-readiness-screen'
import { evaluateTuiIdle, PROGRAM_SIGN_IN_BLOCK_PERSIST_MS } from './tui-idle-evidence'
import { ptyTuiIdleEvidence, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import './launched-agent-composer-readiness'

const FIXTURES_DIR = join(__dirname, '../../__fixtures__')
const FIXED_NOW = 1_700_000_000_000
const RULE = '─'.repeat(80)

const SIGNING_IN_LINES = [
  'Welcome to the Antigravity CLI. You are currently not signed in.',
  '⣷  Signing in...'
]

const CLEAN_READY_LINES = [
  'Antigravity CLI 1.5.22',
  'user@example.com (Google AI Ultra)',
  'Gemini 4 Neon (High)',
  '~/repo',
  RULE,
  '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
  RULE,
  '? for shortcuts                                          auto · Gemini 4 Neon · high'
]

function makePty(overrides: Partial<RuntimePtyWorktreeRecord> = {}): RuntimePtyWorktreeRecord {
  return {
    ptyId: 'pty-agy',
    incarnationId: 'inc-agy',
    worktreeId: 'repo::/wt',
    connectionId: null,
    runtimeSessionOwned: false,
    isWsl: null,
    wslDistro: null,
    launchConfig: null,
    launchToken: null,
    launchIncarnationId: null,
    launchAgent: 'antigravity',
    launchCommandAgent: null,
    agentSessionOwners: [],
    foregroundAgent: null,
    connected: true,
    disconnectedAt: null,
    lastExitCode: null,
    lastExitCause: null,
    lastAgentStatus: 'idle',
    lastAgentStatusObservedLive: true,
    lastAgentStatusStartedAtEpochMs: null,
    lastAgentStatusRichInvalidatedAtEpochMs: null,
    lastOscTitle: 'agy',
    lastOscTitleAt: 1,
    lastOscTitleEpochMs: FIXED_NOW,
    managementTitle: null,
    managementTitleAt: null,
    controllerTitle: null,
    title: null,
    titleUpdatedAt: null,
    lastOutputAt: FIXED_NOW - 5_000,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailCutLineNumbers: [],
    tailPartialLineCutRanges: [],
    tailPreview: null,
    waitBlockedAt: null,
    ...overrides
  }
}

function makeSource(overrides: Partial<TuiIdleEvidenceSource> = {}): TuiIdleEvidenceSource {
  return {
    quiescenceMs: 3_000,
    getAdoptedPtyIdleStatus: () => null,
    getPaneAgent: () => 'antigravity',
    getFirstPartyAgentStatus: () => null,
    readScreenLines: () => null,
    readRuledScreen: () => null,
    readCaughtUpRuledScreen: () => null,
    ...overrides
  }
}

async function replayFixture(name: string): Promise<string[]> {
  const emulator = new HeadlessEmulator({ cols: 120, rows: 40, scrollback: 200 })
  try {
    await emulator.write(readFileSync(join(FIXTURES_DIR, name), 'utf8'))
    return visibleNonBlankTerminalLines(emulator.getVisibleLines())
  } finally {
    emulator.dispose()
  }
}

describe('Antigravity TUI readiness (issue #54349)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds tui-idle during Signing in... regardless of OSC 7501, screen availability, or quiet', () => {
    const tail = SIGNING_IN_LINES.join('\n')

    // 1. Tail-only (no ruled screen), no OSC 7501, shell title `agy`, quiet > 3s, non-launch wait.
    expect(evaluateTuiIdle(ptyTuiIdleEvidence(makeSource(), makePty(), () => tail))).toEqual({
      kind: 'pending',
      quietForeground: 'closed'
    })

    // 2. Manual `agy` terminal (agent === null) with stale OSC 7501 done/programAtRest.
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource({
            getPaneAgent: () => null,
            getFirstPartyAgentStatus: () => ({
              state: 'done',
              updatedAt: FIXED_NOW,
              programAtRest: true
            })
          }),
          makePty({ lastOscTitle: 'zsh', lastAgentStatus: null }),
          () => tail
        )
      )
    ).toEqual({ kind: 'pending', quietForeground: 'closed' })

    // Another agent quoting the splash in its transcript must still settle.
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource({
            getPaneAgent: () => 'codex',
            getFirstPartyAgentStatus: () => ({
              state: 'done',
              updatedAt: FIXED_NOW,
              programAtRest: true
            })
          }),
          makePty({ lastOscTitle: 'codex', launchAgent: 'codex' }),
          () => tail
        )
      ).kind
    ).toBe('ready-strong')

    // 3. OSC 7501 blocked:auth past persistence window still holds while Signing in... is visible (even when agent === null).
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource({
            getPaneAgent: () => null,
            getFirstPartyAgentStatus: () => ({
              state: 'blocked',
              updatedAt: FIXED_NOW,
              programSignInRequiredSince: FIXED_NOW - PROGRAM_SIGN_IN_BLOCK_PERSIST_MS - 1_000
            })
          }),
          makePty({ lastOscTitle: null, lastAgentStatus: null }),
          () => tail
        )
      )
    ).toEqual({ kind: 'pending', quietForeground: 'closed' })

    // 4. Transitions cleanly to agent-sign-in-prompt once the login menu appears.
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource({
            getFirstPartyAgentStatus: () => ({
              state: 'blocked',
              updatedAt: FIXED_NOW,
              programSignInRequiredSince: FIXED_NOW - PROGRAM_SIGN_IN_BLOCK_PERSIST_MS - 1_000
            })
          }),
          makePty(),
          () => `${tail}\nSelect login method:\n> 1. Google OAuth`
        )
      )
    ).toEqual({ kind: 'blocked', reason: 'agent-sign-in-prompt' })

    // 5. Settles once the clean composer replaces Signing in...
    const cleanScreen = { lines: CLEAN_READY_LINES, alternateScreen: false }
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource({
            readRuledScreen: () => cleanScreen,
            getFirstPartyAgentStatus: () => ({
              state: 'done',
              updatedAt: FIXED_NOW,
              programAtRest: true
            })
          }),
          makePty(),
          () => `${tail}\n${CLEAN_READY_LINES.join('\n')}`
        )
      )
    ).toEqual({ kind: 'ready-strong' })
  })

  it('never false-positives on quoted text or any captured antigravity fixture', async () => {
    const quotedReplyLines = [
      'Antigravity CLI 1.5.22',
      'We fixed two bugs: "Signing in..." and "esc to dismiss" banners.',
      'Done.',
      RULE,
      '>',
      RULE,
      '? for shortcuts'
    ]
    expect(isAntigravitySigningInScreen(quotedReplyLines)).toBe(false)
    expect(hasAntigravityAnnouncementBanner(quotedReplyLines)).toBe(false)
    expect(
      evaluateAgentStateRules('antigravity', { readScreenLines: () => quotedReplyLines })
    ).toMatchObject({ state: 'idle', ruleId: 'composer_ready' })

    // agy's feedback survey replaces the composer at any wrap width (#46285); quoted above a composer it is not a veto.
    const wrappedSurvey = [
      "How's the CLI",
      'experience so far?',
      'Help us improve:',
      '[1] Good  [2] Fine',
      '[3] Bad  [0] Skip',
      '',
      '? for shortcuts'
    ]
    expect(isAntigravityScreenInputVeto({ lines: wrappedSurvey, alternateScreen: false })).toBe(
      true
    )
    const quotedSurvey = [...wrappedSurvey.slice(0, 5), RULE, '>', RULE, '? for shortcuts']
    expect(isAntigravityScreenInputVeto({ lines: quotedSurvey, alternateScreen: false })).toBe(
      false
    )

    const expectedRuleByFixture: Record<string, string> = {
      'antigravity-1-2-14-busy-streaming.txt': 'composer_not_shown',
      'antigravity-1-2-14-turn-ended.txt': 'composer_ready',
      'antigravity-1-4-11-busy-with-background-task.txt': 'composer_not_shown',
      'antigravity-1-4-11-draft-with-background-task.txt': 'composer_not_shown',
      'antigravity-1-4-11-ready-background-task.txt': 'composer_ready_background_tasks',
      'antigravity-1-4-11-ready-two-background-tasks.txt': 'composer_ready_background_tasks',
      'antigravity-busy-mid-turn.txt': 'composer_not_shown',
      'antigravity-busy-turn-ended.txt': 'composer_ready',
      'antigravity-dialog-command-palette.txt': 'composer_not_shown',
      'antigravity-dialog-dismissed.txt': 'composer_ready_custom_status_line',
      'antigravity-dialog-model-picker.txt': 'composer_not_shown',
      'antigravity-dialog-trust-workspace.txt': 'composer_not_shown',
      'antigravity-plan-hint-as-draft-127.txt': 'composer_not_shown',
      'antigravity-ready-account-info-hidden.txt': 'composer_not_shown',
      'antigravity-ready-api-key-gemini-model.txt': 'composer_not_shown'
    }
    const fixtures = readdirSync(FIXTURES_DIR).filter(
      (file) => file.startsWith('antigravity-') && file.endsWith('.txt')
    )
    expect(fixtures.length).toBeGreaterThan(0)
    for (const file of fixtures) {
      const lines = await replayFixture(file)
      expect(hasAntigravityAnnouncementBanner(lines), file).toBe(false)
      expect(isAntigravitySigningInScreen(lines), file).toBe(false)
      expect(
        evaluateAgentStateRules('antigravity', { readScreenLines: () => lines })?.ruleId,
        file
      ).toBe(expectedRuleByFixture[file])
    }
  })

  it('recognizes idle composer with background tasks and replacing custom statusLine while holding busy, draft, banner, picker, and built-in footers', () => {
    expect(() => parseAgentStateRuleFiles(RAW_BUNDLED_AGENT_STATE_RULE_FILES)).not.toThrow()

    const customStatus = ['repo · main · ctx 50%', 'quota: 20% left · resets in 1h']
    const tasks = [
      '  ● [16:54:58] uv run seedv web --port 8088 running',
      '  ● [16:54:58] pnpm --dir web/ui dev --port 5173 running',
      '  ● [17:23:14] uv run seedv web --port 8089 running',
      '  ● Agent(self: Worker A) · Gemini 3.5 Flash Lite  Run tests · 4s'
    ]
    const rule = (lines: readonly string[]) =>
      evaluateAgentStateRules('antigravity', { readScreenLines: () => lines })

    expect(
      rule(['All done.', RULE, '>', RULE, ...tasks.slice(0, 3), RULE, ...customStatus])
    ).toMatchObject({
      state: 'idle',
      strength: 'strong',
      requiresQuiet: true,
      ruleId: 'composer_ready_background_tasks_custom_status_line'
    })
    expect(
      rule([
        'All done.',
        RULE,
        '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
        RULE,
        tasks[0],
        RULE,
        'status row 1',
        'status row 2',
        'status row 3'
      ])
    ).toMatchObject({
      state: 'idle',
      strength: 'strong',
      requiresQuiet: true,
      ruleId: 'composer_ready_background_tasks_custom_status_line'
    })
    expect(
      rule(['All done.', RULE, '>', RULE, ...tasks, '  ↓ 2 more', RULE, ...customStatus])
    ).toMatchObject({
      state: 'idle',
      strength: 'strong',
      requiresQuiet: true,
      ruleId: 'composer_ready_background_tasks_overflow_custom_status_line'
    })
    expect(
      rule([
        'All done.',
        RULE,
        '>',
        RULE,
        '  ↑ 2 more',
        ...tasks.slice(0, 2),
        '  ↓ 1 more',
        RULE,
        customStatus[0]
      ])
    ).toMatchObject({
      state: 'idle',
      strength: 'strong',
      requiresQuiet: true,
      ruleId: 'composer_ready_background_tasks_overflow_custom_status_line'
    })

    const heldScreens: readonly (readonly string[])[] = [
      // Active turn spinner directly above composer.
      ['⣷ Running command...', RULE, '>', RULE, tasks[0], RULE, ...customStatus],
      ['⣷ Running command...', RULE, '>', RULE, ...tasks, '  ↓ 2 more', RULE, ...customStatus],
      // agy 1.4.11 puts a tip row between the spinner and the composer.
      ['⣯ Running command...', '└ Tip: Use /context', RULE, '>', RULE, tasks[0], RULE, 'repo'],
      // Announcement dismiss card directly above composer.
      ['┃ esc to dismiss', RULE, '>', RULE, tasks[0], RULE, ...customStatus],
      // Unsent draft in composer.
      ['All done.', RULE, '> fix the bug', RULE, tasks[0], RULE, ...customStatus],
      // Busy hint, picker footer, and built-in subagent/task footers must never pass as custom status rows.
      ['All done.', RULE, '>', RULE, tasks[0], RULE, 'esc to cancel', customStatus[0]],
      ['All done.', RULE, '>', RULE, tasks[0], RULE, '↑/↓ Navigate · enter Select'],
      ['All done.', RULE, '>', RULE, tasks[0], RULE, 'auto · Gemini 4 Neon · high · 1 subagent(s)'],
      ['All done.', RULE, '>', RULE, tasks[0], RULE, 'Gemini 3.8 Flash · low · 2 task(s) · /tasks'],
      // Overflow marker without any task row.
      ['All done.', RULE, '>', RULE, '  ↓ 4 more', RULE, customStatus[0]],
      // Too many custom status rows (>3) or missing status rows below the tray divider.
      ['All done.', RULE, '>', RULE, tasks[0], RULE, 'r1', 'r2', 'r3', 'r4'],
      ['All done.', RULE, '>', RULE, tasks[0], RULE]
    ]
    for (const screen of heldScreens) {
      expect(rule(screen), screen.join(' | ')).toMatchObject({
        state: 'hold',
        ruleId: 'composer_not_shown'
      })
    }
  })
})
