import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import {
  applyCodexSilentTurnEffect,
  classifyCodexSilentTurnNotification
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
import { CodexWatchedTurnRegistry } from './codex-watched-turn-registry'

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
  const turns = new CodexWatchedTurnRegistry()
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
  const hasActiveTools = (): boolean => turns.some((w) => w.activeTools.size > 0)
  // Explicit Stops sharing an in-flight recovery interrupt hold steers until it settles.
  let stopsAwaitingInterrupt = 0
  const holdsSteers = (): boolean =>
    stopsAwaitingInterrupt > 0 || turns.some((w) => w.expired || w.recovering || w.unconfirmed)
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
      hasActiveTools: hasActiveTools(),
      // Scans only watched running turns; acknowledged Stops are tombstoned or marked aborted.
      hasOtherLiveTurn: turns.some(
        (w) =>
          w !== state &&
          session.activeTurnIds?.has(w.turnId) !== false &&
          !session.abortedTurnIds?.has(w.turnId)
      ),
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
    if (disposed || turns.isStopped(turnId)) {
      return
    }
    let state = turns.get(turnId)
    if (!state) {
      state = createWatchedCodexTurnState(turnId)
      turns.track(state)
    }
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

  // A turn whose fallback close waited on a finished turn can escalate now.
  const syncUnconfirmed = (): void => {
    if (turns.some((w) => w.unconfirmed)) {
      syncAll()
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
        const turnId = readCodexTurnId(params)
        if (turnId !== null && turns.takeStopped(turnId)) {
          steerGate.flush()
          syncUnconfirmed()
          return
        }
        const state = turnId !== null ? turns.get(turnId) : turns.latest
        if (state) {
          const finishClosing = state.unconfirmed && session.connection.closed && !session.ended
          clearTurn(state)
          turns.untrack(state)
          steerGate.flush()
          if (finishClosing) {
            escalate(state, session, true)
          }
          syncUnconfirmed()
        }
        return
      }
      if (method === 'serverRequest/resolved') {
        resolveCodexServerRequestPrompt(session.prompts, params)
        syncAll()
        return
      }
      const effect = classifyCodexSilentTurnNotification(method, params)
      if (effect.kind === 'ignore') {
        return
      }
      const turnId = readCodexTurnId(params)
      const state = turnId !== null ? turns.getRunningOrStopped(turnId) : turns.latest
      if (!state) {
        return
      }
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
      const pending =
        turnId !== undefined ? (turns.getRunningOrStopped(turnId)?.pendingInterrupt ?? null) : null
      if (pending) {
        stopsAwaitingInterrupt += 1
        void pending.finally(() => {
          stopsAwaitingInterrupt -= 1
          steerGate.flush()
        })
      }
      // Copied because tombstoning removes entries from `turns` mid-loop.
      for (const state of turnId === undefined ? [...turns.values()] : [turns.get(turnId)]) {
        if (!state) {
          continue
        }
        state.stops += 1
        state.explicitlyStopped = true
        state.expired = state.recovering = state.unconfirmed = state.held = false
        stalledTurnIds.delete(state.turnId)
        clearTurn(state)
        turns.tombstone(state)
      }
      steerGate.flush()
      return pending
    },
    resumeAfterFailedStop: (turnId) => {
      const session = disposed ? undefined : deps.session()
      const state =
        session && !session.ended && deps.isCurrent() ? turns.takeStopped(turnId) : undefined
      if (session && state) {
        state.explicitlyStopped = false
        turns.track(state)
        syncTurn(state, session)
      }
    },
    wasStalledTurn: (turnId) => stalledTurnIds.has(turnId),
    holdsSteers,
    trackedTurnCounts: () => turns.counts(),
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
