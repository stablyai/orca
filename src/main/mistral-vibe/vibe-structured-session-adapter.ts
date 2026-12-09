import { AcpStructuredSessionAdapter } from '../acp/session/acp-structured-session-adapter'
import type { StructuredAgentSessionAdapter } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { vibeObject } from './vibe-wire-values'
import { z } from 'zod'
import { AcpAgentError } from '../acp/transport/acp-errors'
import { admitTranscriptPath } from '../native-chat/transcript-discovery/transcript-path-admission'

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

  checkNativeRewindFiles: NonNullable<StructuredAgentSessionAdapter['checkNativeRewindFiles']> =
    async (input) => {
      input.signal?.throwIfAborted()
      const session = this.live(input.sessionId)
      const response = vibeObject(
        await session.connection.requestExtension('_orca/rewind/files', {
          beforeTurnId: input.beforeTurnId
        })
      )
      input.signal?.throwIfAborted()
      if (response.hasFileChanges !== true || !Array.isArray(response.paths)) {
        return false
      }
      const admitted = await Promise.all(
        response.paths.map(async (path) =>
          typeof path === 'string' ? admitTranscriptPath(session.cwd, path) : null
        )
      )
      return admitted.length > 0 && admitted.every((path) => path !== null)
    }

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
      .object({ threadId: z.string(), beforeTurnId: z.string(), keptTurnId: z.string().nullable() })
      .parse(response.revert)
    return { ok: true, revert }
  }

  rewind: NonNullable<StructuredAgentSessionAdapter['rewind']> = async (input) => {
    const session = this.live(input.sessionId)
    if (session.fence !== input.fence || session.turns.running) {
      return { ok: false, reason: 'busy' }
    }
    try {
      if (input.restoreFiles && !(await this.checkNativeRewindFiles(input))) {
        return { ok: false, reason: 'checkpoint-unavailable' }
      }
      const response = vibeObject(
        await session.connection.requestExtension('_orca/rewind', {
          beforeTurnId: input.beforeTurnId,
          restoreFiles: input.restoreFiles
        })
      )
      const incomplete = Array.isArray(response.restoreErrors) && response.restoreErrors.length > 0
      return response.ok
        ? {
            ok: true,
            ...(input.restoreFiles
              ? { filesRestored: !incomplete, filesRollbackIncomplete: incomplete }
              : {})
          }
        : { ok: false, reason: 'provider-refused' }
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof AcpAgentError ? 'provider-refused' : 'outcome-unknown'
      }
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
        keptTurnId: input.keptTurnId
      })
    )
    return response.ok ? { ok: true } : { ok: false, reason: 'outcome-unknown' }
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
    if (input.change.kind === 'clear') {
      if (goal) {
        await connection.requestExtension('_goal/clear', { sessionId, expectedGoalId: goal.goalId })
      }
    } else {
      if (input.change.kind === 'status' && !goal) {
        return { ok: false, rejected: 'This chat has no goal.' }
      }
      await connection.requestExtension('_goal/set', {
        sessionId,
        ...(goal ? { expectedGoalId: goal.goalId, expectedRevision: goal.revision } : {}),
        ...(input.change.kind === 'set'
          ? { objective: input.change.objective, replace: input.replacesGoal, status: 'active' }
          : { status: input.change.status })
      })
    }
    return { ok: true }
  }
}
