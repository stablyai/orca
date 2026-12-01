import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'
import type { KeptCodexTurn } from '../threads/codex-kept-turn-ordinals'
import {
  applyCodexSilentTurnEffect,
  classifyCodexSilentTurnNotification,
  isCodexSilentTurnSnapshotToolRunning
} from './codex-silent-turn-activity'
import {
  createCodexSteerGate,
  createWatchedCodexTurnState,
  escalateUnconfirmedCodexTurn,
  isCodexTurnSilenceHeld,
  rememberStalledCodexTurn,
  resolveCodexServerRequestPrompt,
  runCodexSilentTurnRecovery,
  type CodexSilentTurnSession,
  type CodexSilentTurnWatch,
  type CodexSilentTurnWatchDeps,
  type WatchedCodexTurnState
} from './codex-silent-turn-steer-gate'
import { interruptCodexTurn } from './codex-structured-turn-cancellation'

export type { CodexSilentTurnSession, CodexSilentTurnWatch, CodexSilentTurnWatchDeps }

/** Bound silent open turns when the upstream stream sends only keepalives. */
export const CODEX_SILENT_TURN_BUDGET_MS = 10 * 60 * 1000
export const CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS = 10_000
export const CODEX_SILENT_TURN_CONFIRM_MS = 10_000

export function createCodexSilentTurnWatch(deps: CodexSilentTurnWatchDeps): CodexSilentTurnWatch {
  const budgetMs = deps.budgetMs ?? CODEX_SILENT_TURN_BUDGET_MS
  const interruptTimeoutMs = deps.interruptTimeoutMs ?? CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS
  const confirmMs = deps.confirmMs ?? CODEX_SILENT_TURN_CONFIRM_MS
  const interrupt = deps.interruptTurn ?? interruptCodexTurn
  const turns = new Map<string, WatchedCodexTurnState>()
  const stalledTurnIds = new Set<string>()
  let disposed = false
  let closingServer = false
  const tokenUsage: { lastSignature: string | null } = { lastSignature: null }

  const clearTimer = (state: WatchedCodexTurnState): void => {
    clearTimeout(state.timer ?? undefined)
    state.timer = null
  }
  const clearTurn = (state: WatchedCodexTurnState): void => {
    clearTimer(state)
    state.recoveryAbort?.abort()
    state.recoveryAbort = null
  }
  const hasActiveTools = (): boolean => [...turns.values()].some((w) => w.activeTools.size > 0)
  const holdsSteers = (): boolean =>
    [...turns.values()].some((w) => w.expired || w.recovering || w.unconfirmed)
  const steerGate = createCodexSteerGate(holdsSteers)

  const armTimer = (state: WatchedCodexTurnState, session: CodexSilentTurnSession): void => {
    const blocked =
      disposed ||
      state.explicitlyStopped ||
      state.recovering ||
      state.unconfirmed ||
      state.timer !== null ||
      isCodexTurnSilenceHeld(state.activeTools.size, session)
    if (blocked) {
      return
    }
    state.activeSinceCheck = false
    state.timer = setTimeout(() => {
      state.timer = null
      onTick(state)
    }, budgetMs)
    state.timer.unref?.()
  }

  const escalate = (
    state: WatchedCodexTurnState,
    session: CodexSilentTurnSession,
    allowClosed?: true
  ): void => {
    if (closingServer || disposed || !deps.isCurrent()) {
      return
    }
    closingServer = escalateUnconfirmedCodexTurn({
      session,
      turnId: state.turnId,
      hasActiveTools: hasActiveTools(),
      ...(allowClosed ? { allowClosed } : {}),
      onDone: () => {
        closingServer = false
      }
    })
  }

  const syncTurn = (state: WatchedCodexTurnState, session: CodexSilentTurnSession): void => {
    if (disposed || state.explicitlyStopped || state.recovering) {
      clearTimer(state)
    } else if (state.unconfirmed) {
      clearTimer(state)
      escalate(state, session)
    } else if (isCodexTurnSilenceHeld(state.activeTools.size, session)) {
      clearTimer(state)
      state.held = true
    } else {
      state.held = false
      armTimer(state, session)
    }
  }

  const onTick = (state: WatchedCodexTurnState): void => {
    const session =
      !disposed && !state.explicitlyStopped && turns.get(state.turnId) === state
        ? deps.session()
        : undefined
    if (!session || session.ended || !deps.isCurrent()) {
      return
    }
    if (isCodexTurnSilenceHeld(state.activeTools.size, session)) {
      state.held = true
      return
    }
    if (state.activeSinceCheck) {
      armTimer(state, session)
      return
    }
    if (!session.activeTurnIds?.has(state.turnId) || session.abortedTurnIds?.has(state.turnId)) {
      return
    }
    state.expired = true
    state.recovering = true
    clearTimer(state)
    rememberStalledCodexTurn(stalledTurnIds, state.turnId)
    void runCodexSilentTurnRecovery({
      sessionId: deps.sessionId,
      session,
      state,
      interrupt,
      interruptTimeoutMs,
      confirmMs,
      logger: deps.logger,
      isStillCurrent: () =>
        !disposed &&
        turns.get(state.turnId) === state &&
        deps.isCurrent() &&
        deps.session() === session,
      onFinish: (unconfirmed) => {
        if (unconfirmed) {
          state.unconfirmed = true
          escalate(state, session)
        } else {
          steerGate.flush()
        }
      }
    })
  }

  const startTurn = (turnId: string, runningToolItemIds: readonly string[] = []): void => {
    if (disposed) {
      return
    }
    const state = turns.get(turnId) ?? createWatchedCodexTurnState(turnId)
    turns.set(turnId, state)
    for (const itemId of runningToolItemIds) {
      state.activeTools.add(`item:${itemId}`)
    }
    const session = deps.session()
    if (session) {
      syncTurn(state, session)
    }
  }

  const syncAll = (markActivity = false): void => {
    const session = disposed ? undefined : deps.session()
    if (!session || session.ended || !deps.isCurrent()) {
      return
    }
    for (const state of turns.values()) {
      if (markActivity) {
        state.activeSinceCheck = true
      }
      syncTurn(state, session)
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
          const finishClosing = state.unconfirmed && session.connection.closed && !session.ended
          clearTurn(state)
          turns.delete(turnId)
          steerGate.flush()
          if (finishClosing) {
            escalate(state, session, true)
          }
        }
        return
      }
      if (method === 'serverRequest/resolved') {
        resolveCodexServerRequestPrompt(session.prompts, params)
        syncAll()
        return
      }
      const turnId = readCodexTurnId(params)
      const state = turnId !== null ? turns.get(turnId) : [...turns.values()].at(-1)
      if (!state) {
        return
      }
      const effect = classifyCodexSilentTurnNotification(method, params)
      if (applyCodexSilentTurnEffect(state.activeTools, effect, tokenUsage)) {
        state.activeSinceCheck = true
        if (
          effect.kind === 'tool-started' ||
          effect.kind === 'tool-completed' ||
          (!state.unconfirmed && (state.held || state.timer === null))
        ) {
          syncTurn(state, session)
        }
      }
    },
    observeAnswer: () => syncAll(true),
    syncHolds: () => syncAll(false),
    noteExplicitStop: (turnId) => {
      const pending = turnId !== undefined ? (turns.get(turnId)?.pendingInterrupt ?? null) : null
      for (const state of turnId === undefined ? [...turns.values()] : [turns.get(turnId)]) {
        if (!state) {
          continue
        }
        state.stops += 1
        state.explicitlyStopped = true
        state.expired = state.recovering = state.unconfirmed = state.held = false
        stalledTurnIds.delete(state.turnId)
        clearTurn(state)
      }
      steerGate.flush()
      return pending
    },
    resumeAfterFailedStop: (turnId) => {
      const session = disposed ? undefined : deps.session()
      const state = turns.get(turnId)
      if (session && !session.ended && deps.isCurrent() && state?.explicitlyStopped) {
        state.explicitlyStopped = false
        syncTurn(state, session)
      }
    },
    wasStalledTurn: (turnId) => stalledTurnIds.has(turnId),
    holdsSteers,
    blocksSteer: (turnId) => {
      const state = turns.get(turnId)
      return Boolean(state && (state.expired || state.recovering || state.unconfirmed))
    },
    waitUntilSteerGateClears: steerGate.wait,
    dispose: () => {
      disposed = true
      tokenUsage.lastSignature = null
      for (const state of turns.values()) {
        clearTurn(state)
      }
      turns.clear()
      stalledTurnIds.clear()
      steerGate.clear()
    }
  }
}

export function attachCodexSilentTurnWatch(input: {
  sessionId: string
  session: CodexSession
  sessions: ReadonlyMap<string, CodexSession>
  deps: Pick<
    CodexStructuredSessionAdapterDeps,
    'silentTurnBudgetMs' | 'silentTurnInterruptTimeoutMs' | 'silentTurnConfirmMs' | 'logger'
  >
  keptTurns: readonly KeptCodexTurn[]
}): void {
  const { sessionId, session, sessions, deps, keptTurns } = input
  const watch = createCodexSilentTurnWatch({
    sessionId,
    session: () => sessions.get(sessionId),
    isCurrent: () => sessions.get(sessionId) === session && !session.ended,
    logger: deps.logger,
    budgetMs: deps.silentTurnBudgetMs,
    interruptTimeoutMs: deps.silentTurnInterruptTimeoutMs,
    confirmMs: deps.silentTurnConfirmMs
  })
  for (const turn of keptTurns) {
    if (turn.threadId === session.threadId && turn.status === 'inProgress') {
      session.dispatchEchoes.opened(session.threadId, turn.turnId)
      watch.seedRunningTurn(
        turn.turnId,
        turn.items.filter(isCodexSilentTurnSnapshotToolRunning).map((item) => item.id)
      )
    }
  }
  session.silentTurnWatch = watch
}
