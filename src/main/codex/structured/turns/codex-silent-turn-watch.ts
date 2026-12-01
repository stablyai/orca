import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { classifyCodexSilentTurnNotification } from './codex-silent-turn-activity'
import {
  applyCodexSilentTurnEffect,
  createCodexSteerGateWaiters,
  escalateOwnCodexSilentTurn,
  isCodexTurnSilenceHeld,
  rememberStalledCodexTurn,
  runCodexSilentTurnInterrupt,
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
  /** True once the silence deadline expired on this turn; cleared only on authoritative end. */
  expired: boolean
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
  const holdsSteers = (): boolean =>
    [...turns.values()].some((w) => w.recovering || w.unconfirmed || w.expired)
  const steerGate = createCodexSteerGateWaiters(holdsSteers)
  const targetTurn = (params: unknown): WatchedTurnState | undefined => {
    const turnId = readCodexTurnId(params)
    return turnId !== null ? turns.get(turnId) : [...turns.values()].at(-1)
  }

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

  const syncTurnTimer = (state: WatchedTurnState, session: CodexSilentTurnSession): void => {
    if (disposed || state.recovering) {
      clearTurnTimer(state)
      return
    }
    if (state.unconfirmed) {
      clearTurnTimer(state)
      if (session.connection.sharedRecovery) {
        session.connection.sharedRecovery.noteStateChanged()
      } else {
        escalateOwnServer(state, session)
      }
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

  const recoverSilentTurn = (state: WatchedTurnState, session: CodexSilentTurnSession): void => {
    if (!session.activeTurnIds?.has(state.turnId) || session.abortedTurnIds?.has(state.turnId)) {
      return
    }
    state.expired = true
    state.recovering = true
    clearTurnTimer(state)
    rememberStalledCodexTurn(stalledTurnIds, state.turnId)
    const { fence, acquisitionGeneration } = session
    const stops = state.stops
    void runCodexSilentTurnInterrupt({
      session,
      turnId: state.turnId,
      interrupt,
      interruptTimeoutMs,
      confirmMs,
      hasActiveTools,
      stillCurrent: () =>
        !disposed &&
        state.stops === stops &&
        turns.get(state.turnId) === state &&
        deps.isCurrent() &&
        deps.session() === session &&
        !session.ended &&
        session.fence === fence &&
        session.acquisitionGeneration === acquisitionGeneration &&
        session.activeTurnIds?.has(state.turnId) === true,
      onConfirmed: () => {
        state.recovering = false
      },
      onUnconfirmed: () => {
        state.recovering = false
        state.unconfirmed = true
      },
      escalateOwnServer: () => escalateOwnServer(state, session)
    })
  }

  const startTurn = (turnId: string, runningToolItemIds: readonly string[] = []): void => {
    if (disposed) {
      return
    }
    let state = turns.get(turnId)
    if (!state) {
      state = {
        turnId,
        activeTools: new Set(),
        lastActivityAt: Date.now(),
        timer: null,
        held: false,
        expired: false,
        recovering: false,
        unconfirmed: false,
        stops: 0
      }
      turns.set(turnId, state)
    }
    for (const itemId of runningToolItemIds) {
      state.activeTools.add(`item:${itemId}`)
    }
    const session = deps.session()
    if (session) {
      syncTurnTimer(state, session)
    }
  }

  const syncAll = (touchActivity = false): void => {
    const session = disposed ? undefined : deps.session()
    if (!session || session.ended || !deps.isCurrent()) {
      return
    }
    const now = touchActivity ? Date.now() : 0
    for (const state of turns.values()) {
      if (touchActivity) {
        state.lastActivityAt = now
      }
      syncTurnTimer(state, session)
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
          steerGate.flush()
        }
        return
      }
      if (method === 'serverRequest/resolved') {
        syncAll()
        return
      }
      const state = targetTurn(params)
      if (!state) {
        return
      }
      const effect = classifyCodexSilentTurnNotification(method, params)
      if (applyCodexSilentTurnEffect(state.activeTools, effect)) {
        state.lastActivityAt = Date.now()
        if (
          effect.kind === 'tool-started' ||
          effect.kind === 'tool-completed' ||
          state.unconfirmed ||
          state.held ||
          state.timer === null
        ) {
          syncTurnTimer(state, session)
        }
      }
    },

    observeAnswer: () => syncAll(true),
    syncHolds: () => syncAll(false),

    noteExplicitStop: (turnId) => {
      const session = disposed ? undefined : deps.session()
      for (const state of turnId === undefined ? [...turns.values()] : [turns.get(turnId)]) {
        if (!state) {
          continue
        }
        // Stop owns cancellation now; keep expired steer-hold until turn/completed, and re-arm budget if refused.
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
      steerGate.flush()
    },

    wasStalledTurn: (turnId) => stalledTurnIds.has(turnId),
    holdsSteers,
    blocksSteer: (turnId) => {
      const s = turns.get(turnId)
      return Boolean(s && (s.recovering || s.unconfirmed || s.expired))
    },
    waitUntilSteerGateClears: steerGate.wait,
    dispose: () => {
      disposed = true
      for (const state of turns.values()) {
        clearTurnTimer(state)
      }
      turns.clear()
      stalledTurnIds.clear()
      steerGate.clear()
    }
  }
}
