import { describe, expect, it } from 'vitest'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING
} from '../../../terminal/output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import { terminalDeliveryRefusal } from '../../../terminal/wait/terminal-delivery-refusal'
import { evaluateTuiIdle } from '../../../terminal/wait/tui-idle-evidence'
import {
  ptyTuiIdleEvidence,
  type TuiIdleEvidenceSource
} from '../../../terminal/wait/tui-idle-evidence-source'
import type { TuiIdleHookTurn } from '../../../terminal/wait/tui-idle-hook-lane'

const FIXED_NOW = 1_700_000_000_000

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
    lastAgentStatus: 'working',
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
    lastOutputAt: FIXED_NOW - 100,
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

function makeSource(
  hookTurn: TuiIdleHookTurn | null,
  agent: TuiAgent = 'antigravity'
): TuiIdleEvidenceSource {
  return {
    quiescenceMs: 3_000,
    getAdoptedPtyIdleStatus: () => null,
    getPaneAgent: () => agent,
    getFirstPartyAgentStatus: () => null,
    readScreenLines: () => ['Running command...'],
    readRuledScreen: () => ({ lines: ['Running command...'], alternateScreen: false }),
    readCaughtUpRuledScreen: () => ({ lines: ['Running command...'], alternateScreen: false }),
    getHookTurn: () => hookTurn
  }
}

describe('Antigravity turn-end PreToolUse permission delivery gate (#61854)', () => {
  it('blocks mid-turn mail delivery when PreToolUse sets permission/blockedReason, then allows once PostToolUse clears it', () => {
    const pty = makePty()
    const blockedSource = makeSource({
      state: 'permission',
      blockedReason: 'agent-interactive-prompt'
    })
    const blockedEvidence = ptyTuiIdleEvidence(blockedSource, pty, () => '')
    const blockedVerdict = evaluateTuiIdle(blockedEvidence)
    expect(blockedVerdict).toEqual({ kind: 'blocked', reason: 'agent-interactive-prompt' })
    expect(
      terminalDeliveryRefusal({
        verdict: blockedVerdict,
        recognizedAgent: true,
        readScreenInputVeto: blockedEvidence.readScreenInputVeto
      })
    ).toEqual({ kind: 'blocked', reason: 'agent-interactive-prompt' })

    // Once PostToolUse clears the wait back to non-blocking working, mid-turn delivery is allowed again.
    const clearedSource = makeSource({ state: 'working', blockedReason: null })
    const clearedEvidence = ptyTuiIdleEvidence(clearedSource, pty, () => '')
    const clearedVerdict = evaluateTuiIdle(clearedEvidence)
    expect(clearedVerdict).toEqual({ kind: 'working' })
    expect(
      terminalDeliveryRefusal({
        verdict: clearedVerdict,
        recognizedAgent: true,
        readScreenInputVeto: clearedEvidence.readScreenInputVeto
      })
    ).toBeNull()
  })

  it.each(['codex', 'dsh'] as const)(
    'ignores permission/blockedReason for %s so mid-turn mail still flows',
    (agent) => {
      const pty = makePty({ launchAgent: agent, lastOscTitle: agent })
      const evidence = ptyTuiIdleEvidence(
        makeSource({ state: 'permission', blockedReason: 'agent-interactive-prompt' }, agent),
        pty,
        () => ''
      )
      const verdict = evaluateTuiIdle(evidence)
      expect(verdict).toEqual({ kind: 'working' })
      expect(
        terminalDeliveryRefusal({
          verdict,
          recognizedAgent: true,
          readScreenInputVeto: evidence.readScreenInputVeto
        })
      ).toBeNull()
    }
  )
})
