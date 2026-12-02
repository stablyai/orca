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
import { findAntigravityComposerIndex } from '../../agent-state-rules/antigravity-text-composer'
import {
  hasAntigravityAnnouncementBanner,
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

    const fixtures = readdirSync(FIXTURES_DIR).filter(
      (file) => file.startsWith('antigravity-') && file.endsWith('.txt')
    )
    expect(fixtures.length).toBeGreaterThan(0)
    for (const file of fixtures) {
      const lines = await replayFixture(file)
      expect(hasAntigravityAnnouncementBanner(lines), file).toBe(false)
      expect(isAntigravitySigningInScreen(lines), file).toBe(false)
    }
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
