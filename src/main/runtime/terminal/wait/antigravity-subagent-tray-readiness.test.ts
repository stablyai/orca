import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { evaluateAgentStateRules } from '../../agent-state-rules/agent-state-rules-engine'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { evaluateTuiIdle } from './tui-idle-evidence'
import { ptyTuiIdleEvidence, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'
import { evaluateHookTurn } from './tui-idle-hook-lane'

const FIXED_NOW = 1_700_000_000_000
const RULE = '─'.repeat(80)

const ANNOUNCEMENT_NEON_LINES = [
  'Antigravity CLI 1.5.22',
  '┃ Introducing Gemini 4 Neon',
  '┃ esc to dismiss',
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

describe('Antigravity subagent tray and turn-end hook readiness (#54976)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('reads idle composer with active subagents, overflow rows, and stacked statusLine, while holding busy/draft/banner screens', () => {
    const idleTwoSubagents = [
      '● Spawned 2 subagents (ctrl+o to expand)',
      '  Launched both',
      RULE,
      '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
      RULE,
      '  ● Agent(self: Worker B) · Gemini 3.5 Flash Lite  Run sleep 30 · 4s',
      '  ● Agent(self: Worker A) · Gemini 3.5 Flash Lite  Sleep for 30 seconds · 5s',
      RULE,
      '? for shortcuts                                auto · Gemini 4 Neon · high · 2 subagent(s)'
    ]
    const idleMixedTray = [
      RULE,
      '>',
      RULE,
      '  ● Agent(self: Worker A) · Gemini 3.5 Flash Lite  Run sleep 30 · 4s',
      '  ● [14:46:49] sleep 300 running',
      RULE,
      '? for shortcuts                  auto · Gemini 4 Neon · high · 1 subagent(s) · 1 task(s)'
    ]
    const idleOverflowSubagents = [
      RULE,
      '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
      RULE,
      '  ● Agent(self: W7) · Gemini 3.5 Flash Lite  Run sleep 40 · 3s',
      '  ● Agent(self: W6) · Gemini 3.5 Flash Lite  Sleep for 40 seconds · 6s',
      '  ● Agent(self: W5) · Gemini 3.5 Flash Lite  Messaged Parent Agent · 10s',
      '  ● Agent(self: W4) · Gemini 3.5 Flash Lite  Messaged Parent Agent · 14s',
      '  ↓ 4 more',
      RULE,
      '? for shortcuts           auto · Gemini 4 Neon · high · 7 subagent(s) · 1 task(s) · /tasks'
    ]
    const idleScrolledOverflow = [
      RULE,
      '>',
      RULE,
      '  ↑ 2 more',
      '  ● Agent(self: W5) · Gemini 3.5 Flash Lite  Messaged Parent Agent · 10s',
      '  ● Agent(self: W4) · Gemini 3.5 Flash Lite  Messaged Parent Agent · 14s',
      '  ↓ 2 more',
      RULE,
      '? for shortcuts'
    ]

    expect(
      evaluateAgentStateRules('antigravity', { readScreenLines: () => idleTwoSubagents })
    ).toMatchObject({
      state: 'idle',
      strength: 'strong',
      requiresQuiet: true,
      ruleId: 'composer_ready_background_tasks'
    })
    expect(
      evaluateAgentStateRules('antigravity', { readScreenLines: () => idleMixedTray })
    ).toMatchObject({
      state: 'idle',
      strength: 'strong',
      requiresQuiet: true,
      ruleId: 'composer_ready_background_tasks'
    })
    expect(
      evaluateAgentStateRules('antigravity', { readScreenLines: () => idleOverflowSubagents })
    ).toMatchObject({
      state: 'idle',
      strength: 'strong',
      requiresQuiet: true,
      ruleId: 'composer_ready_background_tasks_overflow'
    })
    expect(
      evaluateAgentStateRules('antigravity', {
        readScreenLines: () => [...idleOverflowSubagents, 'my-custom-status-line · ctx 42%']
      })
    ).toMatchObject({
      state: 'idle',
      strength: 'strong',
      requiresQuiet: true,
      ruleId: 'composer_ready_background_tasks_overflow'
    })
    expect(
      evaluateAgentStateRules('antigravity', { readScreenLines: () => idleScrolledOverflow })
    ).toMatchObject({
      state: 'idle',
      strength: 'strong',
      requiresQuiet: true,
      ruleId: 'composer_ready_background_tasks_overflow'
    })

    // Busy, draft, announcement banner, and overflow-without-items screens must still hold.
    const busySubagents = [
      ...idleTwoSubagents.slice(0, -1),
      'esc to cancel                                  auto · Gemini 4 Neon · high · 2 subagent(s)'
    ]
    const draftSubagents = [
      RULE,
      '> unsent draft',
      RULE,
      '  ● Agent(self: Worker A) · Gemini 3.5 Flash Lite  Run sleep 30 · 4s',
      RULE,
      '                                               auto · Gemini 4 Neon · high · 1 subagent(s)'
    ]
    const bannerSubagents = ['┃ esc to dismiss', ...idleTwoSubagents.slice(2)]
    const pipeBannerOverflow = ['| esc to dismiss', ...idleOverflowSubagents]
    const overflowWithoutTask = [RULE, '>', RULE, '  ↓ 4 more', RULE, '? for shortcuts']
    for (const screen of [
      busySubagents,
      draftSubagents,
      bannerSubagents,
      pipeBannerOverflow,
      overflowWithoutTask
    ]) {
      expect(
        evaluateAgentStateRules('antigravity', { readScreenLines: () => screen })
      ).toMatchObject({ state: 'hold', ruleId: 'composer_not_shown' })
    }

    // Live turn-end hook evidence settles delivery/tui-idle even when screen rules hold, while working hooks defer and screen vetoes still win.
    const unknownScreen = {
      lines: ['Antigravity CLI 1.5.22', 'custom footer'],
      alternateScreen: false
    }
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource({
            readRuledScreen: () => unknownScreen,
            getHookTurn: () => ({ state: 'done', blockedReason: null })
          }),
          makePty({ lastOutputAt: FIXED_NOW - 100 }),
          () => ''
        )
      )
    ).toEqual({ kind: 'ready-strong' })
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource({
            readRuledScreen: () => ({ lines: ANNOUNCEMENT_NEON_LINES, alternateScreen: false }),
            getHookTurn: () => ({ state: 'done', blockedReason: null })
          }),
          makePty(),
          () => ''
        )
      )
    ).toEqual({ kind: 'pending', quietForeground: 'closed' })
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource({
            readRuledScreen: () => ({ lines: idleTwoSubagents, alternateScreen: false }),
            getHookTurn: () => ({ state: 'working', blockedReason: null })
          }),
          makePty(),
          () => ''
        )
      )
    ).toEqual({ kind: 'ready-strong' })

    // PreToolUse permission/blockedReason must not be discarded by turn-end authority (#61854).
    expect(
      evaluateHookTurn('antigravity', () => ({
        state: 'permission',
        blockedReason: 'agent-interactive-prompt'
      }))
    ).toEqual({ kind: 'blocked', reason: 'agent-interactive-prompt' })
    expect(
      evaluateHookTurn('antigravity', () => ({
        state: 'working',
        blockedReason: 'agent-permission'
      }))
    ).toEqual({ kind: 'blocked', reason: 'agent-permission' })
    expect(
      evaluateHookTurn('antigravity', () => ({ state: 'permission', blockedReason: null }))
    ).toEqual({ kind: 'pending', quietForeground: 'closed' })
    expect(
      evaluateHookTurn('antigravity', () => ({ state: 'working', blockedReason: null }))
    ).toBeNull()
    expect(
      evaluateTuiIdle(
        ptyTuiIdleEvidence(
          makeSource({
            readRuledScreen: () => ({ lines: idleTwoSubagents, alternateScreen: false }),
            getHookTurn: () => ({
              state: 'permission',
              blockedReason: 'agent-interactive-prompt'
            })
          }),
          makePty(),
          () => ''
        )
      )
    ).toEqual({ kind: 'blocked', reason: 'agent-interactive-prompt' })

    // Non-Antigravity turn-end profiles (Codex, dsh) keep done-only hook authority.
    for (const agent of ['codex', 'dsh'] as const) {
      expect(
        evaluateHookTurn(agent, () => ({
          state: 'permission',
          blockedReason: 'agent-interactive-prompt'
        }))
      ).toBeNull()
    }
  })
})
