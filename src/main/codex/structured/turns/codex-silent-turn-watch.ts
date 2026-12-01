import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { classifyCodexSilentTurnNotification } from './codex-silent-turn-activity'
import {
  applyCodexSilentTurnEffect,
  escalateOwnCodexSilentTurn,
  isCodexTurnSilenceHeld,
  protectedCodexOwnWorkReason,
  rememberStalledCodexTurn,
  type CodexSilentTurnSession,
  type CodexSilentTurnWatch,
  type CodexSilentTurnWatchDeps
} from './codex-silent-turn-escalation'
import { interruptCodexTurn } from './codex-structured-turn-cancellation'

export type { CodexSilentTurnSession, CodexSilentTurnWatch, CodexSilentTurnWatchDeps }

/** Bound silent open turns when the upstream stream sends only keepalives. */
export const CODEX_SILENT_TURN_BUDGET_MS = 10 * 60 * 1000
export const CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS = 10_000
export const CODEX_SILENT_TURN_CONFIRM_MS = 10_000

type WatchedTurnState = {
  readonly turnId: string
  readonly activeTools: Set<string>
  lastActivityAt: number
  timer: ReturnType<typeof setTimeout> | null
  held: boolean
  recovering: boolean
  unconfirmed: boolean
  stops: number
}

export function createCodexSilentTurnWatch(deps: CodexSilentTurnWatchDeps): CodexSilentTurnWatch {
  const budgetMs = deps.budgetMs ?? CODEX_SILENT_TURN_BUDGET_MS
  const interruptTimeoutMs = deps.interruptTimeoutMs ?? CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS
  const confirmMs = deps.confirmMs ?? CODEX_SILENT_TURN_CONFIRM_MS
  const interrupt = deps.interruptTurn ?? interruptCodexTurn
  const turns = new Map<string, WatchedTurnState>()
  const stalledTurnIds = new Set<string>()
  let disposed = false
  let closingOwnServer = false

  const clearTurnTimer = (state: WatchedTurnState): void => {
    if (state.timer !== null) {
      clearTimeout(state.timer)
      state.timer = null
    }
  }

  const isHeld = (state: WatchedTurnState, session: CodexSilentTurnSession): boolean =>
    isCodexTurnSilenceHeld(state.activeTools.size, session)

  const hasActiveTools = (): boolean => [...turns.values()].some((w) => w.activeTools.size > 0)
  const hasAnyUnconfirmed = (): boolean => [...turns.values()].some((w) => w.unconfirmed)
  const targetTurn = (params: unknown): WatchedTurnState | undefined =>
    readCodexTurnId(params) !== null
      ? turns.get(readCodexTurnId(params)!)
      : [...turns.values()].at(-1)

  const schedule = (state: WatchedTurnState, session: CodexSilentTurnSession): void => {
    if (
      disposed ||
      state.recovering ||
      state.unconfirmed ||
      state.timer !== null ||
      isHeld(state, session)
    ) {
      return
    }
    const due = Math.max(0, state.lastActivityAt + budgetMs - Date.now())
    const timer = setTimeout(() => {
      state.timer = null
      onDeadline(state)
    }, due)
    timer.unref?.()
    state.timer = timer
  }

  const syncTurnTimer = (state: WatchedTurnState, session: CodexSilentTurnSession): void => {
    if (disposed || state.recovering || state.unconfirmed) {
      clearTurnTimer(state)
      return
    }
    if (isHeld(state, session)) {
      clearTurnTimer(state)
      state.held = true
      return
    }
    if (state.held) {
      state.held = false
      state.lastActivityAt = Date.now()
    }
    schedule(state, session)
  }

  const noteActivity = (state: WatchedTurnState, session: CodexSilentTurnSession): void => {
    state.lastActivityAt = Date.now()
    syncTurnTimer(state, session)
  }

  const escalateOwnServer = (state: WatchedTurnState, session: CodexSilentTurnSession): void => {
    if (closingOwnServer || disposed || !deps.isCurrent() || session.ended) {
      return
    }
    closingOwnServer = escalateOwnCodexSilentTurn({
      sessionId: deps.sessionId,
      session,
      turnId: state.turnId,
      hasActiveWatchedTools: hasActiveTools(),
      logger: deps.logger,
      onDone: () => {
        closingOwnServer = false
      }
    })
  }

  const onDeadline = (state: WatchedTurnState): void => {
    if (disposed || turns.get(state.turnId) !== state) {
      return
    }
    const session = deps.session()
    if (!session || session.ended || !deps.isCurrent()) {
      return
    }
    if (isHeld(state, session)) {
      state.held = true
      return
    }
    if (Date.now() - state.lastActivityAt < budgetMs) {
      schedule(state, session)
      return
    }
    void recoverSilentTurn(state, session)
  }

  const recoverSilentTurn = async (
    state: WatchedTurnState,
    session: CodexSilentTurnSession
  ): Promise<void> => {
    if (!session.activeTurnIds?.has(state.turnId) || session.abortedTurnIds?.has(state.turnId)) {
      return
    }
    state.recovering = true
    clearTurnTimer(state)
    rememberStalledCodexTurn(stalledTurnIds, state.turnId)
    const { fence, acquisitionGeneration, threadId } = session
    const stops = state.stops
    const stillCurrent = (): boolean =>
      !disposed &&
      state.stops === stops &&
      turns.get(state.turnId) === state &&
      deps.isCurrent() &&
      deps.session() === session &&
      !session.ended &&
      session.fence === fence &&
      session.acquisitionGeneration === acquisitionGeneration &&
      session.activeTurnIds?.has(state.turnId) === true
    await interrupt({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: interruptCodexTurn reads only connection, threadId, abortedTurnIds, and dispatchEchoes.
      session: session as CodexSession,
      threadId,
      turnId: state.turnId,
      requestTimeoutMs: interruptTimeoutMs
    }).catch(() => undefined)
    if (!stillCurrent()) {
      return
    }
    await session.turnOpenWaits.wait(state.turnId, confirmMs)
    if (!stillCurrent()) {
      return
    }
    // Codex never confirmed the end: retain correlation and escalate by actual server ownership.
    state.recovering = false
    state.unconfirmed = true
    if (session.connection.sharedRecovery) {
      session.connection.sharedRecovery.quarantine(
        () => protectedCodexOwnWorkReason(session, state.turnId, hasActiveTools()) === null
      )
    } else {
      escalateOwnServer(state, session)
    }
  }

  const startTurn = (turnId: string, runningToolItemIds: readonly string[] = []): void => {
    if (disposed) {
      return
    }
    const session = deps.session()
    const existing = turns.get(turnId)
    if (existing) {
      for (const itemId of runningToolItemIds) {
        existing.activeTools.add(`item:${itemId}`)
      }
      if (session) {
        noteActivity(existing, session)
      }
      return
    }
    const state: WatchedTurnState = {
      turnId,
      activeTools: new Set(runningToolItemIds.map((itemId) => `item:${itemId}`)),
      lastActivityAt: Date.now(),
      timer: null,
      held: false,
      recovering: false,
      unconfirmed: false,
      stops: 0
    }
    turns.set(turnId, state)
    if (session) {
      syncTurnTimer(state, session)
    }
  }

  const syncAllHolds = (): void => {
    if (disposed) {
      return
    }
    const session = deps.session()
    if (!session || session.ended || !deps.isCurrent()) {
      return
    }
    for (const state of turns.values()) {
      if (state.unconfirmed && !session.connection.sharedRecovery) {
        escalateOwnServer(state, session)
      } else {
        syncTurnTimer(state, session)
      }
    }
  }

  return {
    seedRunningTurn: (turnId, runningToolItemIds = []) => startTurn(turnId, runningToolItemIds),

    observeNotification: (threadId, method, params) => {
      const session = disposed ? undefined : deps.session()
      if (!session || threadId !== session.threadId) {
        return
      }
      if (method === 'turn/started') {
        const turnId = readCodexTurnId(params)
        if (turnId) {
          startTurn(turnId)
        }
        return
      }
      if (method === 'turn/completed') {
        const turnId = readCodexTurnId(params) ?? [...turns.keys()].at(-1)
        const state = turnId ? turns.get(turnId) : undefined
        if (turnId && state) {
          clearTurnTimer(state)
          turns.delete(turnId)
          if (!hasAnyUnconfirmed()) {
            session.connection.sharedRecovery?.clearQuarantine()
          }
        }
        return
      }
      if (method === 'serverRequest/resolved') {
        syncAllHolds()
        return
      }
      const state = targetTurn(params)
      if (
        state &&
        applyCodexSilentTurnEffect(
          state.activeTools,
          classifyCodexSilentTurnNotification(method, params)
        )
      ) {
        noteActivity(state, session)
      }
    },

    observeAnswer: () => {
      const session = disposed ? undefined : deps.session()
      if (!session || session.ended || !deps.isCurrent()) {
        return
      }
      for (const state of turns.values()) {
        noteActivity(state, session)
      }
    },

    syncHolds: syncAllHolds,

    noteExplicitStop: (turnId) => {
      const session = disposed ? undefined : deps.session()
      const stopped = turnId === undefined ? [...turns.values()] : [turns.get(turnId)]
      for (const state of stopped) {
        if (!state) {
          continue
        }
        // Stop owns this turn's end now; a refused Stop leaves a fresh budget.
        state.stops += 1
        state.recovering = false
        state.unconfirmed = false
        state.held = false
        stalledTurnIds.delete(state.turnId)
        clearTurnTimer(state)
        state.lastActivityAt = Date.now()
        if (session) {
          syncTurnTimer(state, session)
        }
      }
      if (session && !hasAnyUnconfirmed()) {
        session.connection.sharedRecovery?.clearQuarantine()
      }
    },

    wasStalledTurn: (turnId) => stalledTurnIds.has(turnId),

    holdsSteers: () => [...turns.values()].some((state) => state.recovering || state.unconfirmed),

    blocksSteer: (turnId) =>
      turns.get(turnId)?.recovering === true || turns.get(turnId)?.unconfirmed === true,

    dispose: () => {
      disposed = true
      for (const state of turns.values()) {
        clearTurnTimer(state)
      }
      turns.clear()
      stalledTurnIds.clear()
    }
  }
}
