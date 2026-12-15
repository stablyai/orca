import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { hookAuthority } from '../../agent-state-rules/agent-state-rules-engine'
import { evaluateTuiIdle, type TuiIdleEvaluationInput } from './tui-idle-evidence'
import { readTuiIdleHookTurn } from './tui-idle-hook-lane'

const NOW = 1_800_000_000_000
const PANE = 'tab-1:22222222-2222-4222-8222-222222222222'

// ZCode paints no OSC title and keeps repainting at rest, so its output never goes quiet (#70200).
function zcodeRow(state: 'working' | 'waiting' | 'done', receivedAt = NOW): AgentStatusIpcPayload {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook lane reads only these fields.
  return {
    paneKey: PANE,
    connectionId: null,
    receivedAt,
    evidenceObservedAt: receivedAt,
    stateStartedAt: receivedAt,
    state,
    prompt: 'Reply with exactly: PING',
    agentType: 'zcode',
    launchToken: 'tok'
  } as AgentStatusIpcPayload
}

function input(
  rows: readonly AgentStatusIpcPayload[],
  overrides: Partial<TuiIdleEvaluationInput> = {}
): TuiIdleEvaluationInput {
  return {
    // The pane printed just now, and its name-only title reads as idle.
    record: { lastAgentStatus: 'idle', lastOutputAt: NOW, lastOscTitle: 'ZCode' },
    readTailBlockedReason: () => null,
    readPositiveBodyEvidence: () => false,
    readQuietReadyBodyEvidence: () => false,
    readAgentRuleVerdict: () => null,
    readScreenInputVeto: () => null,
    readProgramSignInWaitScreen: () => false,
    titleObservedAtEpochMs: NOW,
    agent: 'zcode',
    firstPartyStatus: null,
    readHookTurn: () =>
      readTuiIdleHookTurn({
        agent: 'zcode',
        handles: [],
        paneKeys: [PANE],
        hookRows: rows,
        launchToken: 'tok',
        resolveBlockedText: () => null
      }),
    quiescenceMs: 500,
    readCommandPainted: () => true,
    ...overrides
  }
}

describe('tui-idle for a ZCode pane', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('takes ZCode hooks as authoritative', () => {
    expect(hookAuthority('zcode')).toBe('authoritative')
  })

  it('settles on a session start or turn end even while the screen keeps repainting', () => {
    expect(evaluateTuiIdle(input([zcodeRow('done')]))).toEqual({ kind: 'ready-strong' })
    expect(evaluateTuiIdle(input([zcodeRow('done')], { launchReadiness: true }))).toEqual({
      kind: 'ready-strong'
    })
  })

  it('stays working through a quiet pause mid-turn, whatever the title says', () => {
    vi.setSystemTime(NOW + 5_000)
    expect(evaluateTuiIdle(input([zcodeRow('working')]))).toEqual({ kind: 'working' })
    expect(
      evaluateTuiIdle(
        input([zcodeRow('working')], {
          record: { lastAgentStatus: 'idle', lastOutputAt: NOW, lastOscTitle: 'ZCode ready' }
        })
      )
    ).toEqual({ kind: 'working' })
  })

  it('holds an open question or approval for the next hook', () => {
    expect(evaluateTuiIdle(input([zcodeRow('waiting')]))).toEqual({
      kind: 'blocked',
      reason: 'agent-interactive-prompt'
    })
  })

  it('does not let a turn end from before the last input speak for the next turn', () => {
    expect(
      evaluateTuiIdle(
        input([zcodeRow('done')], {
          readHookTurn: () =>
            readTuiIdleHookTurn({
              agent: 'zcode',
              handles: [],
              paneKeys: [PANE],
              hookRows: [zcodeRow('done')],
              launchToken: 'tok',
              lastInputAt: NOW + 1,
              resolveBlockedText: () => null
            })
        })
      )
    ).toEqual({ kind: 'pending', quietForeground: 'closed' })
  })

  it('falls back to the other lanes when no hook row joins the pane', () => {
    expect(evaluateTuiIdle(input([]))).toEqual({ kind: 'pending', quietForeground: 'closed' })
  })
})
