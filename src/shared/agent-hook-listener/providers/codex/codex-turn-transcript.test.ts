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
      resetsAt: RESET_SEC * 1000,
      usageLimit: {
        window: 'session',
        resetsAt: RESET_SEC * 1000,
        blockers: [{ provider: 'codex', scope: 'window', minutes: 300, resetsAt: RESET_SEC * 1000 }]
      }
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

  it.each([
    { initial: 99, patch: { used_percent: 100 } },
    { initial: 100, patch: { used_percent: '100', window_minutes: '300', resets_at: 'bad' } }
  ])('retains a reversed window after sparse rollout patch $patch', ({ initial, patch }) => {
    const transcript = createCodexSubagentTranscriptState()
    applyCodexParentTranscript(transcript, new Map(), [
      ev({
        type: 'token_count',
        rate_limits: {
          primary: {
            used_percent: initial,
            window_minutes: 10080,
            resets_at: RESET_SEC
          }
        }
      }),
      ev({ type: 'token_count', rate_limits: { primary: patch } }),
      ev({
        type: 'task_complete',
        turn_id: 'turn',
        error: { codex_error_info: 'usage_limit_exceeded' }
      })
    ])
    expect(codexTranscriptTurnEnd(transcript, 'turn')?.failure?.usageLimit).toEqual({
      window: 'weekly',
      resetsAt: RESET_SEC * 1000,
      blockers: [{ provider: 'codex', scope: 'window', minutes: 10080, resetsAt: RESET_SEC * 1000 }]
    })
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
