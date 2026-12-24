import { expect, it } from 'vitest'
import { dispatchClaudeCommand } from './claude-structured-command-dispatch'
import { resolveClaudeReplayTurn } from './claude-replay-turn-resolution'
import { retireWaiter } from '../dispatch/claude-structured-dispatch-waiters'
import {
  CAPTURED_COMPACT_SESSION_ID,
  CAPTURED_COMPACT_SUCCEEDS
} from '../../fixtures/claude-captured-compact-frames.test-fixture'
import type { ClaudeLateDispatchOutcome } from '../claude-structured-dispatch-state'
import type { ClaudeSession } from '../claude-structured-session-state'

// The transcript saves the /compact row under the sent uuid, so a rewind has to name that one.
it.each([false, true])(
  'records a /compact under its sent uuid, not its result frame (answered late: %s)',
  async (late) => {
    const written: Record<string, unknown>[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch and replay read only these fields.
    const session = {
      providerSessionId: CAPTURED_COMPACT_SESSION_ID,
      commands: [],
      dispatchSequence: 0,
      latestReadDispatchSequence: 0,
      dispatchWaiters: [],
      retiredDispatchWaiters: [],
      replayContentFallbackBlocked: false,
      connection: {
        send: async (message: Record<string, unknown>) => {
          written.push(message)
        }
      }
    } as unknown as ClaudeSession
    const identity = { provider: 'orca', clientMessageId: 'compact-1' } as const
    await dispatchClaudeCommand(session, {
      clientMessageId: 'compact-1',
      turnId: 'turn-1',
      identity,
      resultIdentity: identity,
      running: { kind: 'turn', turnId: 'turn-1', state: 'running' }
    })
    const sentUuid = String(written[0]?.uuid)
    if (late) {
      retireWaiter(session, session.dispatchWaiters[0]!)
    }

    const captured = CAPTURED_COMPACT_SUCCEEDS.find((event) => 'sent' in event)!.sent.uuid
    const frames = JSON.stringify(CAPTURED_COMPACT_SUCCEEDS).replaceAll(captured, sentUuid)
    const settled: ClaudeLateDispatchOutcome[] = []
    const events: typeof CAPTURED_COMPACT_SUCCEEDS = JSON.parse(frames)
    for (const event of events) {
      if ('frame' in event) {
        resolveClaudeReplayTurn(
          session,
          { ...event.frame, parent_tool_use_id: null, session_id: CAPTURED_COMPACT_SESSION_ID },
          (outcome) => settled.push(outcome)
        )
      }
    }

    expect(settled).toEqual([
      {
        clientMessageId: 'compact-1',
        providerIdentity: {
          provider: 'claude',
          sessionId: CAPTURED_COMPACT_SESSION_ID,
          uuid: sentUuid
        }
      }
    ])
  }
)
