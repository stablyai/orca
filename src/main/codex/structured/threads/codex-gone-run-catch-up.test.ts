import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalStatusItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import { reopenKeptCodexState } from './codex-kept-reopen'
import { readKeptCodexSnapshot } from './codex-kept-snapshot'
import { settleKeptCodexHelperTurns } from './codex-kept-turn-ordinals'
import { findMatchedUsageLimitEnd } from './codex-gone-run-catch-up'

describe('codex D4 recovery', () => {
  it.each([
    { replayDay: 14, resetsAt: new Date(2026, 11, 14, 15, 6).getTime() },
    { replayDay: 16, resetsAt: undefined }
  ])(
    'uses the failure date for root and helper reset text on Dec $replayDay',
    async ({ replayDay, resetsAt }) => {
      const clock = vi
        .spyOn(Date, 'now')
        .mockReturnValue(new Date(2026, 11, replayDay, 12).getTime())
      const rows: AgentJournalStatusItem[] = []
      const translator = createCodexJournalTranslator({
        localClock: true,
        primaryThreadId: () => 'main',
        sink: {
          appendItem: (_identity, body) => {
            if (body.kind === 'status' && body.failure?.kind === 'usageLimitReached') {
              rows.push(body)
            }
            return { accepted: true }
          },
          appendTombstone: () => ({ accepted: true }),
          publish: () => {}
        }
      })
      const failed = {
        status: 'failed' as const,
        items: [],
        completedAt: new Date(2026, 11, 14, 10).getTime() / 1000,
        error: { message: 'Try again at 3:05 PM.', codexErrorInfo: 'usageLimitExceeded' }
      }
      try {
        const reopened = await reopenKeptCodexState({
          connection: {
            request: async (method) =>
              method === 'thread/turns/list'
                ? { data: [{ id: 'root-turn', ...failed }] }
                : { data: [] }
          },
          translator,
          sessionId: 'session',
          threadId: 'main',
          journal: null,
          timeoutMs: 1_000,
          helpers: {
            leads: { spawned: new Map(), working: new Map() },
            catchUp: async () => false
          },
          onError: () => {}
        })
        reopened.settleUnrebuilt?.()
        settleKeptCodexHelperTurns(translator, 'session', 'main', [
          { threadId: 'helper', turnId: 'helper-turn', ...failed }
        ])

        expect(rows.map((row) => row.failure?.usageLimit?.resetsAt)).toEqual([resetsAt, resetsAt])
      } finally {
        clock.mockRestore()
      }
    }
  )

  it('preserves structured turn.error in kept snapshot and matches gone-run usage_limit_exceeded rollout endings', async () => {
    const turnError = { message: 'Usage limit reached', codexErrorInfo: 'usageLimitExceeded' }
    const translator = createCodexJournalTranslator({
      sink: {
        appendItem: () => ({ accepted: true }),
        tryAppendItem: () => ({ accepted: true }),
        appendTombstone: () => ({ accepted: true }),
        publish: () => {}
      }
    })
    const { turns } = await readKeptCodexSnapshot({
      connection: {
        request: async (method) =>
          method === 'thread/turns/list'
            ? {
                data: [
                  {
                    id: 'turn-limit',
                    status: 'failed',
                    items: [],
                    startedAt: 100,
                    completedAt: 120,
                    error: turnError
                  }
                ]
              }
            : { data: [] }
      },
      translator,
      threadId: 'main',
      carriedThreadIds: [],
      ownServer: true,
      timeoutMs: 1_000,
      onError: () => {}
    })
    expect(turns[0]?.error).toEqual(turnError)

    const limitAt = Date.parse('2026-12-14T10:00:00.000Z')
    const resetSec = Math.floor(limitAt / 1000) + 3600
    const tokenOnly = JSON.stringify({
      type: 'event_msg',
      timestamp: '2026-12-14T09:59:59.000Z',
      payload: {
        type: 'token_count',
        rate_limits: { limit_id: 'codex', primary: { used_percent: 100, resets_at: resetSec } }
      }
    })
    const failedTurn = JSON.stringify({
      type: 'event_msg',
      timestamp: '2026-12-14T10:00:00.000Z',
      payload: {
        type: 'task_complete',
        turn_id: 'turn-limit',
        error: { codex_error_info: 'usage_limit_exceeded', message: 'Quota hit' }
      }
    })
    const newerStart = JSON.stringify({
      type: 'event_msg',
      timestamp: '2026-12-14T10:01:00.000Z',
      payload: { type: 'task_started', turn_id: 'turn-next' }
    })
    // Bare token_count alone is never a stop.
    expect(findMatchedUsageLimitEnd(tokenOnly, 'turn-limit', limitAt - 10_000)).toBeNull()
    // Matched terminal failure preserves original timestamp and resetsAt.
    expect(
      findMatchedUsageLimitEnd(`${tokenOnly}\n${failedTurn}`, 'turn-limit', limitAt - 10_000)
    ).toEqual({
      at: limitAt,
      resetsAt: resetSec * 1000,
      message: 'Quota hit'
    })
    // A different turn_id is rejected even when its timestamp is >= began.
    expect(
      findMatchedUsageLimitEnd(`${tokenOnly}\n${failedTurn}`, 'turn-other', limitAt - 10_000)
    ).toBeNull()
    // A newer task_started supersedes the earlier failure.
    expect(
      findMatchedUsageLimitEnd(
        `${tokenOnly}\n${failedTurn}\n${newerStart}`,
        'turn-limit',
        limitAt - 10_000
      )
    ).toBeNull()
  })
})
