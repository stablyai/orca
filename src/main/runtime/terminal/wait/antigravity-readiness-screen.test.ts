import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { OrcaRuntimeService } from '../../orca-runtime'
import { AGENT_PROMPT_BRACKETED_PASTE_END } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import { visibleNonBlankTerminalLines } from '../output/tail/terminal-tail-read'
import {
  parseAgentStateRuleFiles,
  RAW_BUNDLED_AGENT_STATE_RULE_FILES
} from '../../agent-state-rules/agent-state-rules-catalog'
import { evaluateAgentStateRules } from '../../agent-state-rules/agent-state-rules-engine'
import { findAntigravityComposerIndex } from '../../agent-state-rules/antigravity-text-composer'
import {
  hasAntigravityAnnouncementBanner,
  hasAntigravityWorkingComposerBox,
  isAntigravityScreenInputVeto,
  isAntigravitySigningInScreen
} from './antigravity-readiness-screen'
import {
  waitForWorkerAgentReady,
  workerStartReadsComposerMarker
} from './launched-agent-composer-readiness'
import {
  evaluateTuiIdle,
  nameOnlyIdleNeedsCorroboration,
  PROGRAM_SIGN_IN_BLOCK_PERSIST_MS
} from './tui-idle-evidence'
import { ptyTuiIdleEvidence, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { RuntimeTerminalWait } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'

const FIXTURES_DIR = join(__dirname, '../../__fixtures__')
const FIXED_NOW = 1_700_000_000_000
const RULE = '─'.repeat(80)

const SIGNING_IN_LINES = [
  'Welcome to the Antigravity CLI. You are currently not signed in.',
  '⣷  Signing in...'
]

const ANNOUNCEMENT_NEON_LINES = [
  'Antigravity CLI 1.5.22',
  'user@example.com (Google AI Ultra)',
  'Gemini 4 Neon (High)',
  '~/repo',
  '┃ Introducing Gemini 4 Neon',
  '┃ Our best balance of intelligence, cost, and latency. Get building today with Neon.',
  '┃ esc to dismiss',
  RULE,
  '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
  RULE,
  '? for shortcuts                                          auto · Gemini 4 Neon · high'
]

const ANNOUNCEMENT_AUTO_LINES = [
  'Antigravity CLI 1.5.21',
  '┃ Auto is now the default agent mode',
  '┃ Edits and safe commands are auto-approved.',
  '┃ esc to dismiss',
  RULE,
  '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
  RULE,
  '? for shortcuts                                          auto · Gemini 4 Neon · high'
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

  it('validates bundled rules and requires corroboration for antigravity name-only titles', () => {
    expect(() => parseAgentStateRuleFiles(RAW_BUNDLED_AGENT_STATE_RULE_FILES)).not.toThrow()
    expect(nameOnlyIdleNeedsCorroboration('antigravity')).toBe(true)
    expect(workerStartReadsComposerMarker('antigravity')).toBe(false)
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

  it('blocks tui-idle on an announcement banner even when OSC 7501 reports idle, and clears immediately after Esc', () => {
    const bannerScreen = { lines: ANNOUNCEMENT_NEON_LINES, alternateScreen: false }
    const bannerTail = ANNOUNCEMENT_NEON_LINES.join('\n')

    expect(
      evaluateAgentStateRules('antigravity', { readScreenLines: () => ANNOUNCEMENT_NEON_LINES })
    ).toMatchObject({ state: 'hold', ruleId: 'composer_not_shown' })
    expect(findAntigravityComposerIndex(bannerTail.toLowerCase())).toBeNull()

    // Even with OSC 7501 state=idle (programAtRest: true), the banner must block readiness.
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource({
            readRuledScreen: () => bannerScreen,
            readCaughtUpRuledScreen: () => bannerScreen,
            getFirstPartyAgentStatus: () => ({
              state: 'done',
              updatedAt: FIXED_NOW,
              programAtRest: true
            })
          }),
          makePty(),
          () => bannerTail
        )
      )
    ).toEqual({ kind: 'blocked', reason: 'agent-startup-menu-prompt' })

    // Even if cursor-addressed redraws left the tail without the banner, the ruled screen still blocks.
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource({
            readRuledScreen: () => bannerScreen,
            readCaughtUpRuledScreen: () => bannerScreen,
            getFirstPartyAgentStatus: () => ({
              state: 'done',
              updatedAt: FIXED_NOW,
              programAtRest: true
            })
          }),
          makePty(),
          () => '? for shortcuts'
        )
      )
    ).toEqual({ kind: 'blocked', reason: 'agent-startup-menu-prompt' })

    // Even without a ruled screen model, tail fallback still blocks tui-idle on an announcement banner.
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource({
            getFirstPartyAgentStatus: () => ({
              state: 'done',
              updatedAt: FIXED_NOW,
              programAtRest: true
            })
          }),
          makePty(),
          () => bannerTail
        )
      )
    ).toEqual({ kind: 'blocked', reason: 'agent-startup-menu-prompt' })

    // Once Esc erases the banner in place on the caught-up screen, readiness settles immediately
    // even while the pre-Esc banner lingers in the raw tail and output is still recent (< 3s).
    const cleanScreen = { lines: CLEAN_READY_LINES, alternateScreen: false }
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource({
            readRuledScreen: () => cleanScreen,
            readCaughtUpRuledScreen: () => cleanScreen,
            getFirstPartyAgentStatus: () => ({
              state: 'done',
              updatedAt: FIXED_NOW,
              programAtRest: true
            })
          }),
          makePty({ lastOutputAt: FIXED_NOW - 100 }),
          () => bannerTail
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

  it('reads an idle composer with stacked statusLine (stack_with_default: true) and holds non-idle screens (#51722)', () => {
    const hint = '? for shortcuts                         auto · Gemini 4 Argon · medium'
    const xhighHint = '? for shortcuts                        auto · Gemini 4 Neon · xhigh'
    const bgHint = '? for shortcuts               Gemini 3.8 Flash · low · 2 task(s) · /tasks'
    const busyHint = 'esc to cancel                           auto · Gemini 4 Argon · medium'
    const modePrompt = '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)'
    const tasks = [
      '● [14:46:49] sleep 300 running',
      '● [14:47:10] sleep 240 running',
      '● [14:47:30] sleep 180 running',
      '● [14:47:50] sleep 120 running',
      '● [14:48:13] sleep 40 running',
      '● [14:48:30] sleep 20 running',
      '● [14:48:45] sleep 10 running'
    ]
    const rule = (lines: readonly string[]) =>
      evaluateAgentStateRules('antigravity', { readScreenLines: () => lines })

    // 1 to 3 custom status rows below `? for shortcuts`, including xhigh effort, narrow bare hint, and decorative dividers.
    expect(rule(['⣷ build saved', RULE, modePrompt, RULE, hint, '📁 orca · main'])).toMatchObject({
      state: 'idle',
      ruleId: 'composer_ready'
    })
    expect(
      rule([RULE, '>', RULE, xhighHint, '📁 orca · main', '────────────', '42% context'])
    ).toMatchObject({ state: 'idle', ruleId: 'composer_ready' })
    expect(rule([RULE, modePrompt, RULE, '? for shortcuts', '📁 orca · main'])).toMatchObject({
      state: 'idle',
      ruleId: 'composer_ready'
    })

    // 1 to 6 running background tasks with 1 to 3 stacked custom rows.
    expect(
      rule([RULE, '>', RULE, ...tasks.slice(0, 6), RULE, bgHint, '📁 orca · main', '42% context'])
    ).toMatchObject({ state: 'idle', ruleId: 'composer_ready_background_tasks' })

    // Stacked statusLine still blocks on announcement banners, busy turns, drafts (including xhigh/max), 4+ rows, 7 tasks, and superseded footers.
    expect(rule([...ANNOUNCEMENT_NEON_LINES, '📁 orca · main'])).toMatchObject({
      state: 'hold',
      ruleId: 'composer_not_shown'
    })
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource({
            readRuledScreen: () => ({
              lines: [...ANNOUNCEMENT_NEON_LINES, '📁 orca · main'],
              alternateScreen: false
            }),
            readCaughtUpRuledScreen: () => ({
              lines: [...ANNOUNCEMENT_NEON_LINES, '📁 orca · main'],
              alternateScreen: false
            }),
            getFirstPartyAgentStatus: () => ({
              state: 'done',
              updatedAt: FIXED_NOW,
              programAtRest: true
            })
          }),
          makePty(),
          () => [...ANNOUNCEMENT_NEON_LINES, '📁 orca · main'].join('\n')
        )
      )
    ).toEqual({ kind: 'blocked', reason: 'agent-startup-menu-prompt' })
    expect(rule([RULE, '>', RULE, busyHint, '📁 orca · main'])).toMatchObject({ state: 'hold' })
    expect(
      rule([RULE, '> dark mode: fix toggle', RULE, 'auto · Gemini 4 Neon · xhigh', '📁 orca'])
    ).toMatchObject({ state: 'hold' })
    expect(rule([RULE, '>', RULE, hint, 'row 1', 'row 2', 'row 3', 'row 4'])).toMatchObject({
      state: 'hold'
    })
    expect(rule([RULE, '>', RULE, ...tasks, RULE, bgHint, '📁 orca · main'])).toMatchObject({
      state: 'hold'
    })
    expect(rule([RULE, '>', RULE, hint, RULE, '> unsent draft', RULE])).toMatchObject({
      state: 'hold',
      ruleId: 'stacked_newer_composer_below_hint'
    })
    expect(
      rule([RULE, '>', RULE, tasks[0], RULE, bgHint, '📁 orca', RULE, '> unsent draft'])
    ).toMatchObject({
      state: 'hold',
      ruleId: 'stacked_newer_composer_below_hint'
    })
    expect(
      rule([RULE, '>', RULE, hint, '📁 orca', '42% context', RULE, '> unsent draft'])
    ).toMatchObject({
      state: 'hold',
      ruleId: 'composer_not_shown'
    })
    expect(rule([RULE, '>', RULE, hint, '>', 'esc to cancel', '📁 orca'])).toMatchObject({
      state: 'hold',
      ruleId: 'stacked_invalid_footer'
    })
    expect(rule([RULE, '>', RULE, hint, '↑/↓ Navigate · enter Select'])).toMatchObject({
      state: 'hold',
      ruleId: 'stacked_invalid_footer'
    })
    expect(rule([RULE, '>', RULE, hint, '? for shortcuts'])).toMatchObject({
      state: 'hold',
      ruleId: 'stacked_invalid_footer'
    })
  })

  it('auto-dismisses stacked announcement banners with Esc during fresh worker-start and refuses unsafe states', async () => {
    const screens = [ANNOUNCEMENT_NEON_LINES, ANNOUNCEMENT_AUTO_LINES, CLEAN_READY_LINES]
    let step = 0
    const sentTexts: string[] = []
    const listeners = new Set<(data: string) => void>()

    const makeWait = (satisfied: boolean): RuntimeTerminalWait => ({
      handle: 'term-agy',
      condition: 'tui-idle',
      satisfied,
      status: 'running',
      exitCode: null,
      ...(satisfied ? {} : { blockedReason: 'agent-startup-menu-prompt' })
    })

    const runtime = {
      waitForTerminal: vi.fn(async () => makeWait(step >= 2)),
      waitForFreshWorkerComposer: vi.fn(async () => makeWait(true)),
      getTerminalPtyIdForHandle: () => 'pty-agy',
      readLaunchedAgentForeground: vi.fn(async () => 'agent' as const),
      readTerminal: vi.fn(async () => ({
        handle: 'term-agy',
        status: 'running' as const,
        nextCursor: '0',
        source: 'screen' as const,
        tail: screens[step],
        truncated: false
      })),
      sendTerminal: vi.fn(async (_handle: string, action: { text?: string }) => {
        if (action.text) {
          sentTexts.push(action.text)
        }
        step = Math.min(step + 1, screens.length - 1)
        for (const listener of listeners) {
          listener('\x1b[2K')
        }
        return { handle: 'term-agy', accepted: true, bytesWritten: action.text?.length ?? 0 }
      }),
      subscribeToTerminalData: (_ptyId: string, listener: (data: string) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      readRecentTerminalOutput: () => ''
    }

    const readyPromise = waitForWorkerAgentReady(runtime, 'term-agy', {
      agent: 'antigravity',
      reusesTerminal: false,
      timeoutMs: 15_000
    })
    await vi.runAllTimersAsync()
    const ready = await readyPromise
    expect(ready.satisfied).toBe(true)
    expect(sentTexts).toEqual(['\x1b', '\x1b'])

    // Must never send Esc when a user draft is in the composer or when a shell is in front.
    const unsafeSent: string[] = []
    const unsafeRuntime = {
      ...runtime,
      waitForTerminal: vi.fn(async () => makeWait(false)),
      readTerminal: vi.fn(async () => ({
        handle: 'term-agy',
        status: 'running' as const,
        nextCursor: '0',
        source: 'screen' as const,
        tail: ANNOUNCEMENT_NEON_LINES,
        draft: 'user typing',
        truncated: false
      })),
      sendTerminal: vi.fn(async (_handle: string, action: { text?: string }) => {
        if (action.text) {
          unsafeSent.push(action.text)
        }
        return { handle: 'term-agy', accepted: true, bytesWritten: 1 }
      })
    }
    const blocked = await waitForWorkerAgentReady(unsafeRuntime, 'term-agy', {
      agent: 'antigravity',
      reusesTerminal: false,
      timeoutMs: 15_000
    })
    expect(blocked).toMatchObject({
      satisfied: false,
      blockedReason: 'agent-startup-menu-prompt'
    })
    expect(unsafeSent).toEqual([])
  })
})

class WindowsAntigravityRuntime extends OrcaRuntimeService {
  protected override getPtyWriteHostPlatform(): NodeJS.Platform {
    return 'win32'
  }

  setupAntigravityPty(ptyId: string, worktreeId: string): string {
    this.registerPty(ptyId, worktreeId)
    const pty = this.ptysById.get(ptyId)
    if (!pty) {
      throw new Error(`Missing PTY ${ptyId}`)
    }
    pty.launchAgent = 'antigravity'
    return this.issuePtyHandle(pty)
  }
}

const WIN_CLEAN_COMPOSER =
  `\x1b[2J\x1b[H\x1b[?2004hAntigravity CLI 1.5.18\r\n` +
  `${RULE}\r\n` +
  `> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)\r\n` +
  `${RULE}\r\n` +
  `? for shortcuts                                          auto · Gemini 4 Neon · high\r\n`

const WIN_BANNER_FRAME =
  `\x1b[2J\x1b[HAntigravity CLI 1.5.18\r\n` +
  `┃ Introducing Gemini 4 Neon\r\n` +
  `┃ Our best balance of intelligence, cost, and latency. Get building today with Neon.\r\n` +
  `┃ esc to dismiss\r\n` +
  `${RULE}\r\n` +
  `> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)\r\n` +
  `${RULE}\r\n` +
  `? for shortcuts                                          auto · Gemini 4 Neon · high\r\n`

const WIN_BANNER_WITH_DRAFT =
  `\x1b[2J\x1b[HAntigravity CLI 1.5.18\r\n` +
  `┃ Introducing Gemini 4 Neon\r\n` +
  `┃ Our best balance of intelligence, cost, and latency. Get building today with Neon.\r\n` +
  `┃ esc to dismiss\r\n` +
  `${RULE}\r\n` +
  `> Carry out the assigned task.\r\n` +
  `${RULE}\r\n` +
  `? for shortcuts                                          auto · Gemini 4 Neon · high\r\n`

describe('Antigravity announcement banner prompt submission (#51191)', () => {
  it('submits Enter instead of withholding as agent-approval-prompt when an announcement banner arrives asynchronously during Windows worker-start paste', async () => {
    const runtime = new WindowsAntigravityRuntime()
    const writes: string[] = []
    let seq = 1
    runtime.setPtyController({
      write: (_ptyId: string, data: string) => {
        writes.push(data)
        if (data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)) {
          // Real agy sequence: async announcement banner paints above empty composer, then pasted draft echoes.
          queueMicrotask(() => {
            runtime.onPtyData('pty-win-agy', WIN_BANNER_FRAME, ++seq)
            runtime.onPtyData('pty-win-agy', WIN_BANNER_WITH_DRAFT, ++seq)
          })
        }
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: 120, rows: 40 })
    })
    const handle = runtime.setupAntigravityPty('pty-win-agy', 'repo::C:\\wt')
    try {
      runtime.onPtyData('pty-win-agy', WIN_CLEAN_COMPOSER, seq)
      const sent = await runtime.sendTerminalAgentPrompt(handle, 'Carry out the assigned task.', {
        inputKind: 'orchestration',
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-win-51191',
        withholdSubmitOnDialog: true
      })
      expect(writes.includes('\r')).toBe(true)
      expect(sent.prompt?.submit).toMatchObject({ enteredAt: expect.any(Number) })
      expect(await runtime.getTerminalInteractiveWait(handle)).toBeNull()
    } finally {
      await runtime.onPtyExit('pty-win-agy', 0)
    }
  })

  it('does not treat a visible announcement banner as permission or block worker-start submission, while real permission dialogs still withhold Enter', async () => {
    const runtime = new WindowsAntigravityRuntime()
    const writes: string[] = []
    let seq = 1
    let injectRealDialog = false
    runtime.setPtyController({
      write: (_ptyId: string, data: string) => {
        writes.push(data)
        if (data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)) {
          queueMicrotask(() => {
            runtime.onPtyData(
              'pty-win-agy-2',
              injectRealDialog
                ? '\x1b[2J\x1b[HPermission required\r\nAllow once  Reject\r\n'
                : WIN_BANNER_WITH_DRAFT,
              ++seq
            )
          })
        }
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: 120, rows: 40 })
    })
    const handle = runtime.setupAntigravityPty('pty-win-agy-2', 'repo::C:\\wt')
    try {
      runtime.onPtyData('pty-win-agy-2', WIN_BANNER_FRAME, seq)
      expect(await runtime.getTerminalInteractiveWait(handle)).toBeNull()
      expect((await runtime.getTerminalAgentStatus(handle)).status).not.toBe('permission')

      const sent = await runtime.sendTerminalAgentPrompt(handle, 'Carry out the assigned task.', {
        inputKind: 'orchestration',
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-win-banner-live',
        withholdSubmitOnDialog: true
      })
      expect(writes.includes('\r')).toBe(true)
      expect(sent.prompt?.submit).toMatchObject({ enteredAt: expect.any(Number) })

      // A genuine permission dialog arriving after paste must still withhold Enter.
      writes.length = 0
      injectRealDialog = true
      runtime.onPtyData('pty-win-agy-2', WIN_CLEAN_COMPOSER, ++seq)
      const held = await runtime.sendTerminalAgentPrompt(handle, 'Run another task.', {
        inputKind: 'orchestration',
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-win-real-dialog',
        withholdSubmitOnDialog: true
      })
      expect(writes.includes('\r')).toBe(false)
      expect(held.prompt?.submit).toMatchObject({ withheldFor: 'agent-interactive-prompt' })
    } finally {
      await runtime.onPtyExit('pty-win-agy-2', 0)
    }
  })

  it('clears a previously answered trust dialog when agy paints its composer with an announcement banner, and matches ASCII pipe borders', async () => {
    const runtime = new WindowsAntigravityRuntime()
    let seq = 1
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: 120, rows: 40 })
    })
    const handle = runtime.setupAntigravityPty('pty-win-agy-3', 'repo::C:\\wt')
    try {
      const trustDialog = readFileSync(
        join(FIXTURES_DIR, 'antigravity-dialog-trust-workspace.txt'),
        'utf8'
      )
      runtime.onPtyData('pty-win-agy-3', trustDialog, seq)
      expect(await runtime.getTerminalInteractiveWait(handle)).toMatchObject({
        source: 'prompt-text',
        reason: 'agent-trust-workspace'
      })

      runtime.onPtyData('pty-win-agy-3', WIN_BANNER_FRAME, ++seq)
      expect(await runtime.getTerminalInteractiveWait(handle)).toBeNull()

      const asciiBannerLines = [
        'Antigravity CLI 1.5.18',
        '| Introducing Gemini 4 Neon',
        '| esc to dismiss',
        RULE,
        '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
        RULE,
        '? for shortcuts'
      ]
      expect(hasAntigravityAnnouncementBanner(asciiBannerLines)).toBe(true)
      expect(
        evaluateAgentStateRules('antigravity', { readScreenLines: () => asciiBannerLines })
      ).toMatchObject({ state: 'hold', ruleId: 'composer_not_shown' })
    } finally {
      await runtime.onPtyExit('pty-win-agy-3', 0)
    }
  })

  it('classifies working vs idle/picker Antigravity composer boxes including custom statusLine', () => {
    expect(hasAntigravityWorkingComposerBox([RULE, '>', RULE, 'esc to cancel'])).toBe(true)
    expect(
      hasAntigravityWorkingComposerBox(['⣷ Running command...', RULE, '>', RULE, 'branch: main'])
    ).toBe(true)
    expect(hasAntigravityWorkingComposerBox(['All done.', RULE, '>', RULE, 'branch: main'])).toBe(
      false
    )
    expect(hasAntigravityWorkingComposerBox(['⣷ Done', RULE, '>', RULE, '? for shortcuts'])).toBe(
      false
    )
    expect(
      hasAntigravityWorkingComposerBox([
        RULE,
        '> Pick',
        RULE,
        '↑/↓ Navigate · enter Select',
        'esc to cancel'
      ])
    ).toBe(false)
  })
})
