import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createHookListenerState } from '../../listener-state'
import { normalizeCodexEvent } from './codex-events'
import {
  isCodexParentStatusTranscriptLine,
  isCodexStatusTranscriptLine
} from './codex-status-transcript-line'
import {
  applyCodexParentTranscript,
  codexTranscriptTurnEnd,
  createCodexSubagentTranscriptState,
  reconcileCodexSubagentTranscript
} from './codex-subagent-transcript'
import { codexRolloutEndsAtLimitCut } from './codex-turn-transcript'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function writeRollout(lines: readonly unknown[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-codex-rollout-'))
  dirs.push(dir)
  const file = join(dir, 'rollout-2026-12-08T18-00-00-019b-test.jsonl')
  writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`, 'utf8')
  return file
}

describe('codex rollout turn-end failure and rate-limit reset', () => {
  const TURN_TS = '2026-12-08T18:00:00.000Z'
  const RESET_SEC = Math.floor(Date.UTC(2026, 11, 8, 20, 0, 0) / 1000)
  const ev = (payload: Record<string, unknown>) => ({
    type: 'event_msg',
    timestamp: TURN_TS,
    payload
  })

  it('keeps task_complete.error.codex_error_info and latest account rate_limits reset', () => {
    const rollout = writeRollout([
      ev({
        type: 'token_count',
        rate_limits: {
          limit_id: 'codex',
          primary: { used_percent: 100, window_minutes: 300, resets_at: RESET_SEC },
          secondary: { used_percent: 42, window_minutes: 10080, resets_at: RESET_SEC + 86400 }
        }
      }),
      // Model-specific bucket must not overwrite account-wide rate limits.
      ev({
        type: 'token_count',
        rate_limits: {
          limit_id: 'codex-mini',
          primary: { used_percent: 100, window_minutes: 300, resets_at: RESET_SEC + 9999 }
        }
      }),
      ev({
        type: 'task_complete',
        turn_id: 'turn-limit',
        error: {
          message: "You've hit your usage limit. Try again at 8:00 PM.",
          codex_error_info: 'usage_limit_exceeded'
        }
      })
    ])

    const state = createHookListenerState()
    const paneKey = 'tab-1:leaf-1'
    normalizeCodexEvent(state, 'UserPromptSubmit', 'hi', paneKey, {
      session_id: 'sess-1',
      turn_id: 'turn-limit',
      transcript_path: rollout
    })
    const stopped = normalizeCodexEvent(state, 'Stop', '', paneKey, {
      session_id: 'sess-1',
      turn_id: 'turn-limit',
      transcript_path: rollout
    })

    expect(stopped?.mainAgent?.outcome).toBe('failure')
    expect(stopped?.mainAgent?.failure).toEqual({
      error: 'usage_limit_exceeded',
      message: "You've hit your usage limit. Try again at 8:00 PM.",
      resetsAt: RESET_SEC * 1000
    })
  })

  it('produces no failure on older builds that omit typed error info or non-limit errors', () => {
    const rollout = writeRollout([
      ev({
        type: 'token_count',
        rate_limits: { limit_id: 'codex', primary: { used_percent: 100, resets_at: RESET_SEC } }
      }),
      ev({
        type: 'task_complete',
        turn_id: 'turn-old-build',
        error: { message: 'Usage limit reached' }
      }),
      ev({
        type: 'task_complete',
        turn_id: 'turn-other-error',
        error: { message: 'Policy refusal', codex_error_info: 'cyber_policy' }
      })
    ])

    const transcript = createCodexSubagentTranscriptState()
    reconcileCodexSubagentTranscript(transcript, new Map(), rollout)

    expect(codexTranscriptTurnEnd(transcript, 'turn-old-build')).toEqual({ end: 'failed' })
    expect(codexTranscriptTurnEnd(transcript, 'turn-other-error')).toEqual({
      end: 'failed',
      failure: { error: 'cyber_policy', message: 'Policy refusal' }
    })
  })

  it('marks the goal stopped only when the limit cut a goal-started turn that changed no goal', () => {
    // Codex 0.172 records the goal sets the user or host makes, never the limit's own stop.
    const limited = (turnId: string) =>
      ev({
        type: 'task_complete',
        turn_id: turnId,
        error: { message: 'Usage limit', codex_error_info: 'usage_limit_exceeded' }
      })
    const started = (turnId: string, trigger: 'goal' | 'user') =>
      ev({ type: 'task_started', turn_id: turnId, turn_attribution: { turn_trigger: trigger } })
    const goalSet = (status: string) =>
      ev({ type: 'thread_goal_updated', threadId: 't', goal: { objective: 'Ship', status } })
    const rollout = writeRollout([
      goalSet('active'),
      started('goal-cut', 'goal'),
      limited('goal-cut'),
      started('user-cut', 'user'),
      limited('user-cut'),
      started('paused-cut', 'goal'),
      goalSet('paused'),
      limited('paused-cut'),
      started('done-cut', 'goal'),
      {
        type: 'response_item',
        timestamp: TURN_TS,
        payload: { type: 'function_call', name: 'update_goal', arguments: '{}' }
      },
      limited('done-cut')
    ])

    const transcript = createCodexSubagentTranscriptState()
    reconcileCodexSubagentTranscript(transcript, new Map(), rollout)

    const stopped = (turnId: string) =>
      codexTranscriptTurnEnd(transcript, turnId)?.failure?.goalStopped
    expect(stopped('goal-cut')).toBe(true)
    // A turn the user typed falls back to the plain continue message.
    expect(stopped('user-cut')).toBeUndefined()
    expect(stopped('paused-cut')).toBeUndefined()
    expect(stopped('done-cut')).toBeUndefined()
  })

  it('keeps a limit-stopped goal only while nothing changed the goal after the cut', () => {
    const cut = ev({
      type: 'task_complete',
      turn_id: 'cut',
      error: { message: 'Usage limit', codex_error_info: 'usage_limit_exceeded' }
    })
    const userGoal = {
      type: 'response_item',
      timestamp: TURN_TS,
      payload: {
        type: 'message',
        role: 'user',
        internal_chat_message_metadata_passthrough: { content_item_kinds: ['user.goal'] }
      }
    }
    const paused = ev({ type: 'thread_goal_updated', goal: { status: 'paused' } })
    expect(codexRolloutEndsAtLimitCut([cut])).toBe(true)
    expect(codexRolloutEndsAtLimitCut([cut, userGoal])).toBe(false)
    expect(codexRolloutEndsAtLimitCut([cut, paused])).toBe(false)
    expect(codexRolloutEndsAtLimitCut([cut, ev({ type: 'task_started', turn_id: 'next' })])).toBe(
      false
    )
    expect(codexRolloutEndsAtLimitCut([ev({ type: 'task_complete', turn_id: 'ok' })])).toBe(false)
    // Goal records alone publish nothing, so they never rebuild an unchanged pane status.
    const transcript = createCodexSubagentTranscriptState()
    expect(applyCodexParentTranscript(transcript, new Map(), [paused, userGoal])).toBe(false)
  })

  it('only decodes token_count rate_limits on parent rollouts without triggering poll churn', () => {
    const withLimits =
      '{"type":"event_msg","payload":{"type":"token_count","rate_limits":{"limit_id":"codex","primary":{"used_percent":100,"resets_at":1800000000}}}}'
    const nullLimits = '{"type":"event_msg","payload":{"type":"token_count","rate_limits":null}}'
    expect(isCodexParentStatusTranscriptLine(withLimits)).toBe(true)
    expect(isCodexParentStatusTranscriptLine(nullLimits)).toBe(false)
    expect(isCodexStatusTranscriptLine(withLimits)).toBe(false)

    const transcript = createCodexSubagentTranscriptState()
    const changed = applyCodexParentTranscript(transcript, new Map(), [JSON.parse(withLimits)])
    expect(changed).toBe(false)
    expect(transcript.rateLimits?.primary).toEqual({ usedPercent: 100, resetsAt: 1800000000 })
  })

  it('ignores an expired 100% window and picks a live nearly-spent window reset', () => {
    const expiredSec = Math.floor(Date.UTC(2026, 11, 8, 17, 0, 0) / 1000)
    const futureSec = Math.floor(Date.UTC(2026, 11, 8, 22, 0, 0) / 1000)
    const rollout = writeRollout([
      ev({
        type: 'token_count',
        rate_limits: {
          limit_id: 'codex',
          primary: { used_percent: 100, resets_at: expiredSec },
          secondary: { used_percent: 99, resets_at: futureSec }
        }
      }),
      ev({
        type: 'task_complete',
        turn_id: 'turn-live-secondary',
        error: { message: 'Usage limit', codex_error_info: 'usage_limit_exceeded' }
      })
    ])
    const transcript = createCodexSubagentTranscriptState()
    reconcileCodexSubagentTranscript(transcript, new Map(), rollout)
    expect(codexTranscriptTurnEnd(transcript, 'turn-live-secondary')?.failure?.resetsAt).toBe(
      futureSec * 1000
    )
  })
})
