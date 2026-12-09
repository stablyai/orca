import { vibeObject, vibeObjects, vibeString, vibeNumber, applyVibePatch } from './vibe-wire-values'
import { vibeEntryUpdates } from './vibe-history-updates'
import { AcpAgentError } from '../acp/transport/acp-errors'
import type { VibeAppServerState } from './vibe-app-server-state'
export function handleVibeNotification(
  owner: VibeAppServerState,
  method: string,
  value: unknown
): void {
  if (
    ![
      'session/snapshot',
      'history/entryAdded',
      'history/entryUpdated',
      'turn/started',
      'turn/completed',
      'session/updated',
      'session/statsUpdated',
      'session/childSessionUpdated'
    ].includes(method)
  ) {
    return
  }
  if (owner.opening) {
    owner.pendingEvents.push([method, value])
    return
  }
  try {
    const params = vibeObject(value)
    const sessionId = vibeString(params.sessionId ?? owner.session.id)
    if (method === 'session/snapshot') {
      const snapshot = vibeObject(params.state)
      if (sessionId === owner.session.id) {
        owner.adopt(snapshot)
      } else {
        const child = vibeObject(snapshot.session)
        owner.childSessions.set(sessionId, child)
        owner.seedUsage(child)
        for (const entry of vibeObjects(snapshot.history)) {
          owner.entries.set(vibeString(entry.id), entry)
        }
      }
      return
    }
    if (method === 'history/entryAdded' || method === 'history/entryUpdated') {
      const previous =
        method === 'history/entryUpdated'
          ? owner.entries.get(vibeString(params.entryId))
          : undefined
      const entry =
        method === 'history/entryAdded'
          ? vibeObject(params.entry)
          : previous
            ? applyVibePatch(previous, params.patch)
            : null
      if (!entry) {
        throw new Error('Vibe updated an unknown history entry')
      }
      owner.entries.set(vibeString(entry.id), entry)
      for (const update of vibeEntryUpdates(entry, previous)) {
        owner.update(update, sessionId)
      }
    } else if (method === 'turn/started') {
      const turn = vibeObject(params.turn)
      owner.activeTurns.set(sessionId, vibeString(turn.id))
      owner.lastTurns.set(sessionId, vibeString(turn.id))
      if (!owner.turnIdentities.has(vibeString(turn.id))) {
        owner.turnIdentities.set(
          vibeString(turn.id),
          sessionId === owner.session.id && owner.pendingPromptId
            ? owner.pendingPromptId
            : String(turn.inputEntryId ?? turn.id)
        )
      }
      if (sessionId === owner.session.id) {
        owner.emit('_vibe/turn', {
          sessionId,
          turn: owner.turnIdentities.get(vibeString(turn.id)),
          started: true
        })
      } else {
        owner.endedChildren.delete(sessionId)
        owner.emit('_vibe/child', {
          rootSessionId: owner.session.id,
          agentId: sessionId,
          state: 'running',
          started: true
        })
      }
    } else if (method === 'turn/completed') {
      const turn = vibeObject(params.turn)
      owner.activeTurns.delete(sessionId)
      if (sessionId === owner.session.id) {
        const pending = owner.pendingTurn
        owner.pendingTurn = undefined
        owner.pendingPromptId = undefined
        if (turn.status === 'failed') {
          pending?.reject(
            new AcpAgentError(
              -32603,
              String(vibeObject(turn.error ?? {}).message ?? 'Vibe turn failed')
            )
          )
        } else {
          pending?.resolve({
            stopReason: turn.status === 'interrupted' ? 'cancelled' : 'end_turn'
          })
        }
        if (!pending) {
          owner.emit('_vibe/turn', {
            sessionId,
            turn: owner.turnIdentities.get(vibeString(turn.id)) ?? turn.id,
            end: true,
            stopReason:
              turn.status === 'interrupted'
                ? 'cancelled'
                : turn.status === 'failed'
                  ? 'error'
                  : 'end_turn',
            ...(turn.error ? { failureDetail: vibeObject(turn.error).message } : {})
          })
        }
      } else {
        const state =
          turn.status === 'interrupted'
            ? 'stopped'
            : turn.status === 'failed'
              ? 'failed'
              : 'completed'
        owner.endedChildren.set(sessionId, state)
        owner.emit('_vibe/child', {
          rootSessionId: owner.session.id,
          agentId: sessionId,
          state,
          ...(turn.error ? { error: vibeObject(turn.error).message } : {})
        })
      }
    } else if (method === 'session/updated') {
      if (sessionId === owner.session.id) {
        owner.session = applyVibePatch(owner.session, params.patch)
        owner.emitGoal(owner.session.goal ?? null)
      } else {
        const child = owner.childSessions.get(sessionId)
        if (child) {
          owner.childSessions.set(sessionId, applyVibePatch(child, params.patch))
        }
      }
    } else if (method === 'session/statsUpdated') {
      const stats = vibeObject(params.stats)
      const session =
        sessionId === owner.session.id
          ? owner.session
          : (owner.childSessions.get(sessionId) ?? owner.childSummaries.get(sessionId))
      const turnId = owner.lastTurns.get(sessionId)
      if (session && turnId) {
        owner.usage.record({
          sessionId,
          turnId,
          at: vibeNumber(params.emittedAt),
          cwd: typeof session.cwd === 'string' ? session.cwd : null,
          model: typeof session.model === 'string' ? session.model : null,
          counts: {
            inputTokens: vibeNumber(stats.sessionPromptTokens),
            outputTokens: vibeNumber(stats.sessionCompletionTokens),
            cachedInputTokens: vibeNumber(stats.sessionCachedTokens)
          }
        })
      }
      owner.update(
        {
          sessionUpdate: 'usage_update',
          used: vibeNumber(stats.contextTokens),
          size: vibeNumber(params.contextWindow)
        },
        sessionId
      )
    } else if (method === 'session/childSessionUpdated') {
      owner.child(vibeObject(params.childSession))
    }
  } catch (error) {
    owner.pendingTurn?.reject(error)
    owner.failed(error instanceof Error ? error : new Error(String(error)))
  }
}
