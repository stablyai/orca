import { BoundedMap } from '#shared/collections/bounded-map'
import type {
  PromptResponse,
  SessionUpdate,
  SessionConfigOption
} from '../acp/generated/acp-protocol.generated'
import type { VibeLiveUsage } from '../usage/mistral-vibe/live-usage'
import {
  vibeObject,
  vibeObjects,
  vibeString,
  vibeNumber,
  type VibeObject
} from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'
import { vibeConfigOptions } from './vibe-session-options'
import { VibePermissionPolicy } from './vibe-permission-policy'

type PendingTurn = {
  turnId?: string
  cancelRequested?: true
  resolve: (value: PromptResponse) => void
  reject: (error: unknown) => void
}
export class VibeAppServerState {
  readonly permissions = new VibePermissionPolicy(
    () => this.session.id,
    (currentModeId) => this.update({ sessionUpdate: 'current_mode_update', currentModeId })
  )
  session: VibeObject = {}
  private readonly entries = new Map<string, Map<string, VibeObject>>()
  readonly activeTurns = new Map<string, string>()
  readonly lastTurns = new Map<string, string>()
  readonly turnIdentities = new BoundedMap<string, string>({ maxEntries: 512 })
  readonly childSessions = new Map<string, VibeObject>()
  readonly childSummaries = new Map<string, VibeObject>()
  // Late stats and idle notifications still need the most recent child metadata.
  readonly endedChildren = new BoundedMap<string, string>({
    maxEntries: 128,
    onEvict: (_, id) => {
      this.childSessions.delete(id)
      this.childSummaries.delete(id)
      this.lastTurns.delete(id)
    }
  })
  pendingTurn?: PendingTurn
  pendingPromptId?: string
  opening = false
  pendingEvents: [string, unknown][] = []
  private configOptions: SessionConfigOption[] = []
  unconfirmedModel: symbol | undefined
  constructor(
    readonly usage: VibeLiveUsage,
    readonly notify: (method: string, value: unknown) => void,
    readonly failed: (error: Error) => void
  ) {}

  readOptions(runtime: VibeObject) {
    this.configOptions = vibeConfigOptions(runtime, this.session, this.permissions.observe(runtime))
    return this.configOptions
  }

  invalidateModel() {
    this.unconfirmedModel = Symbol('Vibe model confirmation')
    delete this.session.model
    delete this.session.reasoningEffort
    this.configOptions = this.configOptions
      .filter((option) => option.category !== 'thought_level')
      .map((option) =>
        option.type === 'select' && option.category === 'model'
          ? { ...option, currentValue: '' }
          : option
      )
    this.update({ sessionUpdate: 'config_option_update', configOptions: this.configOptions })
  }

  confirmModel(runtime: VibeObject) {
    const active = vibeObject(vibeObject(runtime.config).activeModel)
    this.session.model = vibeString(active.alias)
    this.session.reasoningEffort = active.thinking
    this.unconfirmedModel = undefined
  }

  endPending(error: unknown): void {
    this.pendingTurn?.reject(error)
    this.pendingTurn = undefined
    this.pendingPromptId = undefined
  }
  sessionEntries(id: string): Map<string, VibeObject> {
    let entries = this.entries.get(id)
    if (!entries) {
      entries = new Map()
      this.entries.set(id, entries)
    }
    return entries
  }
  finishTurn(id: string): void {
    this.activeTurns.delete(id)
    this.entries.delete(id)
  }
  seedSnapshot(state: VibeObject, session: VibeObject): VibeObject[] {
    const id = vibeString(session.id)
    this.seedUsage(session)
    this.finishTurn(id)
    this.lastTurns.delete(id)
    const turns = vibeObjects(state.turns)
    for (const turn of turns) {
      const turnId = vibeString(turn.id)
      this.lastTurns.set(id, turnId)
      if (turn.status === 'in_progress') {
        this.activeTurns.set(id, turnId)
      }
    }
    const active = vibeObject(session.status ?? {}).activeTurnId
    if (typeof active === 'string') {
      this.activeTurns.set(id, active)
      this.lastTurns.set(id, active)
    }
    const history = vibeObjects(state.history)
    const activeTurn = this.activeTurns.get(id)
    if (activeTurn) {
      this.endedChildren.delete(id)
    }
    const last = this.lastTurns.get(id)
    let opener: string | undefined
    for (const entry of history) {
      const entryId = vibeString(entry.id)
      if (activeTurn && entry.turnId === activeTurn) {
        this.sessionEntries(id).set(entryId, entry)
      }
      if (entry.turnId === last && entry.type === 'message' && entry.role === 'user') {
        opener ??= entryId
      }
    }
    if (id === this.session.id && last && !this.turnIdentities.has(last)) {
      const turn = turns.find((entry) => entry.id === last)
      this.turnIdentities.set(last, String(opener ?? turn?.inputEntryId ?? last))
    }
    return history
  }
  adopt(state: VibeObject): VibeObject[] {
    this.session = vibeObject(state.session)
    const history = this.seedSnapshot(state, this.session)
    for (const child of vibeObjects(state.childSessions)) {
      this.child(child)
    }
    this.emitGoal(this.session.goal ?? null)
    return history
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
            typeof nativeTurn === 'string'
              ? (this.turnIdentities.get(nativeTurn) ?? this.pendingPromptId ?? nativeTurn)
              : (this.pendingPromptId ??
                this.turnIdentities.get(this.lastTurns.get(sessionId) ?? '')),
          eventId: update._meta?.vibeEntryId
        }
      })
    }
  }

  emit(method: string, params: unknown): void {
    this.notify(method, params)
  }
  child(child: VibeObject): void {
    const id = vibeString(child.id)
    const previous = this.childSummaries.get(id)
    if (!this.childSessions.has(id) && !previous) {
      this.seedUsage(child)
    }
    this.childSummaries.set(id, {
      ...previous,
      ...child,
      // Child summaries describe the agent type's model. Preserve the running session's alias.
      ...(typeof previous?.model === 'string' && typeof child.model !== 'string'
        ? { model: previous.model }
        : {})
    })
    const status = vibeObject(child.status)
    const started =
      typeof status.activeTurnId === 'string' && this.activeTurns.get(id) !== status.activeTurnId
    if (started) {
      this.endedChildren.delete(id)
    }
    if (typeof status.activeTurnId === 'string') {
      this.activeTurns.set(id, status.activeTurnId)
      this.lastTurns.set(id, status.activeTurnId)
    } else if (status.type === 'idle') {
      this.finishTurn(id)
      this.endedChildren.set(id, this.endedChildren.get(id) ?? 'idle')
    }
    this.emit('_vibe/child', {
      rootSessionId: this.session.id,
      agentId: id,
      parentAgentId: child.parentSessionId,
      label: child.name,
      ...(started ? { started: true } : {}),
      state: status.type === 'idle' ? (this.endedChildren.get(id) ?? 'idle') : status.type,
      tokens: vibeObject(child.tokenUsage ?? {}).totalTokens
    })
  }
  emitGoal(goal: unknown): void {
    this.emit('_vibe/goal', { sessionId: this.session.id, goal })
  }

  seedUsage(session: VibeObject, source: 'snapshot' | 'rewind' = 'snapshot'): void {
    const counts = vibeObject(session.tokenUsage ?? {})
    this.usage.seed(
      vibeString(session.id),
      {
        inputTokens: vibeNumber(counts.inputTokens),
        outputTokens: vibeNumber(counts.outputTokens),
        cachedInputTokens: vibeNumber(counts.cachedInputTokens)
      },
      source
    )
  }
}
