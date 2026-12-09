import type { PromptResponse, SessionUpdate } from '../acp/generated/acp-protocol.generated'
import type { VibeLiveUsage } from '../mistral-vibe-analytics/live-usage'
import {
  vibeObject,
  vibeObjects,
  vibeString,
  vibeNumber,
  type VibeObject
} from './vibe-wire-values'
type PendingTurn = { resolve: (value: PromptResponse) => void; reject: (error: unknown) => void }
export class VibeAppServerState {
  session: VibeObject = {}
  config: VibeObject = {}
  readonly entries = new Map<string, VibeObject>()
  readonly activeTurns = new Map<string, string>()
  readonly lastTurns = new Map<string, string>()
  readonly turnIdentities = new Map<string, string>()
  readonly childSessions = new Map<string, VibeObject>()
  readonly childSummaries = new Map<string, VibeObject>()
  readonly endedChildren = new Map<string, string>()
  pendingTurn?: PendingTurn
  pendingPromptId?: string
  opening = false
  pendingEvents: [string, unknown][] = []
  constructor(
    readonly usage: VibeLiveUsage,
    readonly notify: (method: string, value: unknown) => void,
    readonly failed: (error: Error) => void
  ) {}
  adopt(state: VibeObject): void {
    this.session = vibeObject(state.session)
    this.seedUsage(this.session)
    this.activeTurns.clear()
    this.lastTurns.clear()
    this.entries.clear()
    const openers = new Map<string, string>()
    for (const entry of vibeObjects(state.history)) {
      this.entries.set(vibeString(entry.id), entry)
      if (
        typeof entry.turnId === 'string' &&
        entry.type === 'message' &&
        entry.role === 'user' &&
        !openers.has(entry.turnId)
      ) {
        openers.set(entry.turnId, vibeString(entry.id))
      }
    }
    for (const turn of vibeObjects(state.turns)) {
      if (!this.turnIdentities.has(vibeString(turn.id))) {
        this.turnIdentities.set(
          vibeString(turn.id),
          String(openers.get(vibeString(turn.id)) ?? turn.inputEntryId ?? turn.id)
        )
      }
      this.lastTurns.set(vibeString(turn.sessionId), vibeString(turn.id))
      if (turn.status === 'in_progress') {
        this.activeTurns.set(vibeString(turn.sessionId), vibeString(turn.id))
      }
    }
    for (const child of vibeObjects(state.childSessions)) {
      this.child(child)
    }
    this.emitGoal(this.session.goal ?? null)
  }
  update(update: SessionUpdate, sessionId = vibeString(this.session.id)): void {
    if (sessionId !== this.session.id) {
      this.emit('_vibe/child', {
        rootSessionId: this.session.id,
        agentId: sessionId,
        parentAgentId: (this.childSessions.get(sessionId) ?? this.childSummaries.get(sessionId))
          ?.parentSessionId,
        update: { sessionId, update }
      })
    } else {
      const nativeTurn = update._meta?.vibeTurnId
      this.notify('session/update', {
        sessionId,
        update,
        _meta: {
          promptId:
            this.pendingPromptId ??
            (typeof nativeTurn === 'string'
              ? (this.turnIdentities.get(nativeTurn) ?? nativeTurn)
              : this.turnIdentities.get(this.lastTurns.get(sessionId) ?? '')),
          eventId: update._meta?.vibeEntryId
        }
      })
    }
  }

  emit(method: string, params: unknown): void {
    this.notify(method, params)
  }
  child(child: VibeObject): void {
    if (
      !this.childSessions.has(vibeString(child.id)) &&
      !this.childSummaries.has(vibeString(child.id))
    ) {
      this.seedUsage(child)
    }
    this.childSummaries.set(vibeString(child.id), child)
    const status = vibeObject(child.status)
    const started =
      typeof status.activeTurnId === 'string' &&
      this.activeTurns.get(vibeString(child.id)) !== status.activeTurnId
    if (typeof status.activeTurnId === 'string') {
      this.activeTurns.set(vibeString(child.id), status.activeTurnId)
    }
    this.emit('_vibe/child', {
      rootSessionId: this.session.id,
      agentId: child.id,
      parentAgentId: child.parentSessionId,
      label: child.name,
      ...(started ? { started: true } : {}),
      state:
        status.type === 'idle'
          ? (this.endedChildren.get(vibeString(child.id)) ?? 'idle')
          : status.type,
      tokens: vibeObject(child.tokenUsage ?? {}).totalTokens
    })
  }
  emitGoal(goal: unknown): void {
    this.emit('_vibe/goal', { sessionId: this.session.id, goal })
  }

  seedUsage(session: VibeObject): void {
    const counts = vibeObject(session.tokenUsage ?? {})
    this.usage.seed(vibeString(session.id), {
      inputTokens: vibeNumber(counts.inputTokens),
      outputTokens: vibeNumber(counts.outputTokens),
      cachedInputTokens: vibeNumber(counts.cachedInputTokens)
    })
  }
}
