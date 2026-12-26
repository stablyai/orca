import {
  vibeObject,
  vibeObjects,
  vibeString,
  vibeNumber,
  type VibeObject
} from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'
import { applyVibePatch } from './vibe-state-patch'
import { vibeEntryUpdates } from '../native-chat/transcript-history/mistral-vibe/vibe-history-updates'
import { AcpAgentError } from '../acp/transport/acp-errors'
import type { VibeAppServerState } from './vibe-app-server-state'
function vibeStopReason(turn: VibeObject) {
  if (turn.stopReason === 'length' || turn.budgetStopReason === 'token_limit') {
    return 'max_tokens'
  }
  if (turn.budgetStopReason === 'price_limit') {
    return 'refusal'
  }
  if (turn.stopReason === 'limit') {
    return 'max_turn_requests'
  }
  return turn.status === 'interrupted' ? 'cancelled' : 'end_turn'
}
export function handleVibeNotification(
  owner: VibeAppServerState,
  method: string,
  value: unknown
): void {
  if (
    ![
      'session/snapshot',
      'runtime/updated',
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
    if (method === 'runtime/updated') {
      if (params.sessionId === owner.session.id) {
        const runtime = vibeObject(params.runtime ?? {})
        if (runtime.config) {
          if (owner.unconfirmedModel) {
            owner.confirmModel(runtime)
          }
          owner.update({
            sessionUpdate: 'config_option_update',
            configOptions: owner.readOptions(runtime)
          })
        } else {
          owner.permissions.observe(runtime)
        }
      }
      return
    }
    if (method === 'session/snapshot') {
      const snapshot = vibeObject(params.state)
      const previous = owner.sessionEntries(sessionId)
      const previousTurn = owner.activeTurns.get(sessionId)
      if (sessionId === owner.session.id) {
        owner.adopt(snapshot)
      } else {
        const child = vibeObject(snapshot.session)
        owner.childSessions.set(sessionId, child)
        owner.child(child)
        owner.seedSnapshot(snapshot, child)
      }
      const activeTurn = owner.activeTurns.get(sessionId)
      for (const [id, entry] of owner.sessionEntries(sessionId)) {
        if (
          typeof entry.turnId === 'string' &&
          (entry.turnId === activeTurn || entry.turnId === previousTurn) &&
          (entry.type === 'reasoning' || (entry.type === 'message' && entry.role === 'assistant'))
        ) {
          for (const update of vibeEntryUpdates(entry, previous.get(id))) {
            owner.update(update, sessionId)
          }
        }
      }
      return
    }
    if (method === 'history/entryAdded' || method === 'history/entryUpdated') {
      const previous =
        method === 'history/entryUpdated'
          ? owner.sessionEntries(sessionId).get(vibeString(params.entryId))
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
      owner.sessionEntries(sessionId).set(vibeString(entry.id), entry)
      for (const update of vibeEntryUpdates(entry, previous)) {
        owner.update(update, sessionId)
      }
    } else if (method === 'turn/started') {
      const turn = vibeObject(params.turn)
      owner.activeTurns.set(sessionId, vibeString(turn.id))
      owner.lastTurns.set(sessionId, vibeString(turn.id))
      if (
        sessionId === owner.session.id &&
        owner.pendingTurn &&
        turn.inputEntryId === owner.pendingPromptId
      ) {
        owner.pendingTurn.turnId = vibeString(turn.id)
      }
      if (!owner.turnIdentities.has(vibeString(turn.id))) {
        owner.turnIdentities.set(
          vibeString(turn.id),
          sessionId === owner.session.id && owner.pendingPromptId
            ? owner.pendingPromptId
            : vibeString(turn.id)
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
      const turnId = vibeString(turn.id)
      const active = owner.activeTurns.get(sessionId)
      if (active && active !== turnId) {
        return
      }
      owner.activeTurns.delete(sessionId)
      if (sessionId === owner.session.id) {
        const current = owner.pendingTurn
        const pending =
          current && (current.turnId === turnId || turn.inputEntryId === owner.pendingPromptId)
            ? current
            : undefined
        if (turn.status === 'failed') {
          pending?.reject(
            new AcpAgentError(
              -32603,
              String(vibeObject(turn.error ?? {}).message ?? 'Vibe turn failed')
            )
          )
        } else {
          pending?.resolve({
            stopReason: vibeStopReason(turn)
          })
        }
        if (pending) {
          owner.pendingTurn = undefined
          owner.pendingPromptId = undefined
        } else {
          owner.emit('_vibe/turn', {
            sessionId,
            turn: owner.turnIdentities.get(vibeString(turn.id)) ?? turn.id,
            end: true,
            stopReason: turn.status === 'failed' ? 'error' : vibeStopReason(turn),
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
        const summary = owner.childSummaries.get(sessionId)
        if (child) {
          owner.childSessions.set(sessionId, applyVibePatch(child, params.patch))
        } else if (summary) {
          // A full-session patch may also address fields the summary never contained.
          const metadata = vibeObjects(params.patch).filter((patch) =>
            ['/model', '/cwd', '/parentSessionId'].includes(String(patch.path))
          )
          if (metadata.length) {
            owner.childSummaries.set(
              sessionId,
              applyVibePatch(
                { model: null, cwd: null, parentSessionId: null, ...summary },
                metadata
              )
            )
          }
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
    owner.endPending(error)
    owner.failed(error instanceof Error ? error : new Error(String(error)))
  }
}
