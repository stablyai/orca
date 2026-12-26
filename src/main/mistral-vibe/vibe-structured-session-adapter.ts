import { AcpStructuredSessionAdapter } from '../acp/session/acp-structured-session-adapter'
import type { StructuredAgentSessionAdapter } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { vibeObject } from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'
import { z } from 'zod'
import { acpControlsSettled } from '../acp/options/acp-session-option-write'
import { applyAcpMessageOptions } from '../acp/turns/acp-message-execution-options'
import { isAgentSessionOptionRejectedError } from '../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { AcpAgentError } from '../acp/transport/acp-errors'

export class VibeStructuredSessionAdapter extends AcpStructuredSessionAdapter {
  override confirmIdle = async (sessionId: string): Promise<'idle' | 'busy' | 'unknown'> => {
    try {
      const session = this.live(sessionId)
      if (session.turns.running || session.lane.openTurnId !== null) {
        return 'busy'
      }
      const id = session.lane.translator.providerSessionId
      const wait = vibeObject(
        await session.connection.requestExtension('_session/subagents/wait', {
          sessionId: id,
          timeoutMs: 0
        })
      )
      if (wait.settled !== true) {
        return 'busy'
      }
      const goal = vibeObject(
        await session.connection.requestExtension('_goal/get', { sessionId: id })
      ).goal
      return goal && vibeObject(goal).status === 'active' ? 'busy' : 'idle'
    } catch {
      return 'unknown'
    }
  }

  rewindSupport: NonNullable<StructuredAgentSessionAdapter['rewindSupport']> = () => ({
    supported: true
  })

  prepareRewind: NonNullable<StructuredAgentSessionAdapter['prepareRewind']> = async (input) => {
    const session = this.live(input.sessionId)
    if (session.fence !== input.fence || session.turns.running) {
      return { ok: false, reason: 'busy' }
    }
    const response = vibeObject(
      await session.connection.requestExtension('_orca/rewind/prepare', {
        beforeTurnId: input.beforeTurnId
      })
    )
    if (!response.ok) {
      return { ok: false, reason: response.reason === 'busy' ? 'busy' : 'invalid-target' }
    }
    const revert = z
      .object({
        threadId: z.string(),
        beforeTurnId: z.string(),
        keptTurnId: z.string().nullable(),
        historyDigest: z.string().length(64),
        keptHistoryDigest: z.string().length(64)
      })
      .parse(response.revert)
    return { ok: true, revert }
  }

  rewind: NonNullable<StructuredAgentSessionAdapter['rewind']> = async (input) => {
    const session = this.live(input.sessionId)
    if (session.fence !== input.fence || session.turns.running) {
      return { ok: false, reason: 'busy' }
    }
    if (input.restoreFiles) {
      return { ok: false, reason: 'checkpoint-unavailable' }
    }
    try {
      const response = vibeObject(
        await session.connection.requestExtension('_orca/rewind', {
          beforeTurnId: input.beforeTurnId,
          historyDigest: input.historyDigest
        })
      )
      return response.ok ? { ok: true } : { ok: false, reason: 'provider-refused' }
    } catch {
      // The server can fail while reading state after committing the cut.
      return { ok: false, reason: 'outcome-unknown' }
    }
  }

  recoverRewind: NonNullable<StructuredAgentSessionAdapter['recoverRewind']> = async (input) => {
    const session = this.live(input.sessionId)
    if (session.fence !== input.fence) {
      return { ok: false, reason: 'busy' }
    }
    const response = vibeObject(
      await session.connection.requestExtension('_orca/rewind/recover', {
        beforeTurnId: input.beforeTurnId,
        keptTurnId: input.keptTurnId,
        historyDigest: input.historyDigest,
        keptHistoryDigest: input.keptHistoryDigest,
        threadId: input.threadId
      })
    )
    return response.ok
      ? { ok: true }
      : { ok: false, reason: response.unchanged ? 'provider-refused' : 'outcome-unknown' }
  }

  changeThreadGoal: NonNullable<StructuredAgentSessionAdapter['changeThreadGoal']> = async (
    input
  ) => {
    const session = this.live(input.sessionId)
    if (session.fence !== input.fence) {
      return { ok: false, rejected: 'The session owner changed.' }
    }
    input.signal?.throwIfAborted()
    const sessionId = session.lane.translator.providerSessionId
    const connection = session.connection
    const current = vibeObject(await connection.requestExtension('_goal/get', { sessionId })).goal
    const goal = current == null ? null : vibeObject(current)
    input.signal?.throwIfAborted()
    try {
      if (input.change.kind === 'clear') {
        if (goal) {
          await connection.requestExtension('_goal/clear', {
            sessionId,
            expectedGoalId: goal.goalId
          })
        }
      } else {
        if (input.change.kind === 'status' && !goal) {
          return { ok: false, rejected: 'This chat has no goal.' }
        }
        if (input.change.kind === 'set' || input.change.status === 'active') {
          const isCurrent = () =>
            !session.closeRequested &&
            session.journalClosed === null &&
            session.fence === input.fence
          await acpControlsSettled(session, input.signal)
          if (!isCurrent() || session.turns.steerCancel.is('recycling')) {
            return { ok: false, rejected: 'The session owner changed.' }
          }
          const applied = await applyAcpMessageOptions(
            session,
            input.executionOptions,
            (key, value) =>
              this.setOption({
                sessionId: input.sessionId,
                fence: input.fence,
                signal: input.signal,
                key,
                value
              }),
            isCurrent,
            input.signal
          )
          input.signal?.throwIfAborted()
          if (!applied || !isCurrent()) {
            return { ok: false, rejected: 'The session owner changed.' }
          }
        }
        await connection.requestExtension('_goal/set', {
          sessionId,
          ...(goal ? { expectedGoalId: goal.goalId, expectedRevision: goal.revision } : {}),
          ...(input.change.kind === 'set'
            ? { objective: input.change.objective, replace: input.replacesGoal, status: 'active' }
            : { status: input.change.status })
        })
      }
    } catch (error) {
      if (isAgentSessionOptionRejectedError(error)) {
        return { ok: false, rejected: error.message }
      }
      if (
        error instanceof AcpAgentError &&
        error.data &&
        typeof error.data === 'object' &&
        'code' in error.data &&
        ['conflict', 'invalid_params', 'not_found'].includes(String(error.data.code))
      ) {
        return { ok: false, rejected: error.message }
      }
      throw error
    }
    return { ok: true }
  }
}
