import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { AGENT_SESSION_STALLED_TURN_SEND_REASON } from '../../../../shared/agent-session/delivery/agent-session-stalled-turn-send'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'
import type { KeptCodexTurn } from '../threads/codex-kept-turn-ordinals'
import {
  CODEX_SILENT_TURN_TOOL_ITEM_TYPES,
  classifyCodexSilentTurnNotification
} from './codex-silent-turn-activity'
import { interruptCodexTurn } from './codex-structured-turn-cancellation'

/** Bound silent open turns when the upstream stream sends only keepalives. */
export const CODEX_SILENT_TURN_BUDGET_MS = 10 * 60 * 1000
export const CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS = 10_000
export const CODEX_SILENT_TURN_CONFIRM_MS = 10_000

export type CodexSilentTurnSession = Pick<
  CodexSession,
  | 'threadId'
  | 'fence'
  | 'acquisitionGeneration'
  | 'ended'
  | 'activeTurnIds'
  | 'abortedTurnIds'
  | 'dispatchEchoes'
  | 'turnOpenWaits'
  | 'connection'
> & { prompts: Pick<CodexSession['prompts'], 'sizes'> }

type WatchedTurnState = {
  readonly turnId: string
  readonly activeTools: Set<string>
  lastActivityAt: number
  timer: ReturnType<typeof setTimeout> | null
  recovering: boolean
  /** Codex never confirmed the interrupt: the turn stays open and new sends are refused. */
  unconfirmed: boolean
  /** Bumped by each Stop, so a recovery that a Stop overtook stands down. */
  stops: number
}

export type CodexSilentTurnWatch = {
  seedRunningTurn: (turnId: string, runningToolItemIds?: readonly string[]) => void
  observeNotification: (threadId: string, method: string, params: unknown) => void
  /** An answer to a prompt, whole or partial: the person acted, so the budget restarts. */
  observeAnswer: () => void
  noteExplicitStop: (turnId?: string) => void
  takeStalledTurn: (turnId: string) => boolean
  /** A turn whose interrupt Codex never confirmed: sends would only join it and never run. */
  refusesSends: () => boolean
  dispose: () => void
}

export type CodexSilentTurnWatchDeps = {
  sessionId: string
  session: () => CodexSilentTurnSession | undefined
  isCurrent: () => boolean
  onStrandedSends: (clientMessageIds: readonly string[]) => void
  budgetMs?: number
  interruptTimeoutMs?: number
  confirmMs?: number
  interruptTurn?: typeof interruptCodexTurn
}

export function attachCodexSilentTurnWatch(input: {
  sessionId: string
  session: CodexSession
  sessions: ReadonlyMap<string, CodexSession>
  deps: Pick<
    CodexStructuredSessionAdapterDeps,
    | 'silentTurnBudgetMs'
    | 'silentTurnInterruptTimeoutMs'
    | 'silentTurnConfirmMs'
    | 'onDispatchSettledLate'
  >
  keptTurns: readonly KeptCodexTurn[]
}): void {
  const { sessionId, session, sessions, deps, keptTurns } = input
  const watch = createCodexSilentTurnWatch({
    sessionId,
    session: () => sessions.get(sessionId),
    isCurrent: () => sessions.get(sessionId) === session && !session.ended,
    onStrandedSends: (clientMessageIds) => {
      for (const clientMessageId of clientMessageIds) {
        void deps.onDispatchSettledLate?.({
          sessionId,
          clientMessageId,
          state: 'unknown',
          reason: AGENT_SESSION_STALLED_TURN_SEND_REASON
        })
      }
    },
    ...(deps.silentTurnBudgetMs !== undefined ? { budgetMs: deps.silentTurnBudgetMs } : {}),
    ...(deps.silentTurnInterruptTimeoutMs !== undefined
      ? { interruptTimeoutMs: deps.silentTurnInterruptTimeoutMs }
      : {}),
    ...(deps.silentTurnConfirmMs !== undefined ? { confirmMs: deps.silentTurnConfirmMs } : {})
  })
  for (const turn of keptTurns) {
    if (turn.threadId === session.threadId && turn.status === 'inProgress') {
      // Reattach replays no starts, so every tool the snapshot shows running holds the turn.
      watch.seedRunningTurn(
        turn.turnId,
        turn.items
          .filter(
            (item) =>
              item.status === 'inProgress' && CODEX_SILENT_TURN_TOOL_ITEM_TYPES.has(item.type)
          )
          .map((item) => item.id)
      )
    }
  }
  session.silentTurnWatch = watch
}

export function createCodexSilentTurnWatch(deps: CodexSilentTurnWatchDeps): CodexSilentTurnWatch {
  const budgetMs = deps.budgetMs ?? CODEX_SILENT_TURN_BUDGET_MS
  const interruptTimeoutMs = deps.interruptTimeoutMs ?? CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS
  const confirmMs = deps.confirmMs ?? CODEX_SILENT_TURN_CONFIRM_MS
  const interrupt = deps.interruptTurn ?? interruptCodexTurn
  const turns = new Map<string, WatchedTurnState>()
  const stalledTurnIds = new Set<string>()
  let disposed = false

  const clearTurnTimer = (state: WatchedTurnState): void => {
    if (state.timer !== null) {
      clearTimeout(state.timer)
      state.timer = null
    }
  }

  // One deadline per turn: activity only moves lastActivityAt, and the timer re-reads it.
  const schedule = (state: WatchedTurnState): void => {
    if (disposed || state.recovering || state.unconfirmed || state.timer !== null) {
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

  const noteActivity = (state: WatchedTurnState): void => {
    state.lastActivityAt = Date.now()
    schedule(state)
  }

  // Any request still waiting on the person holds the turn, a helper's or a partly answered one.
  const held = (state: WatchedTurnState, session: CodexSilentTurnSession): boolean =>
    state.activeTools.size > 0 || session.prompts.sizes.prompts > 0

  const onDeadline = (state: WatchedTurnState): void => {
    if (disposed || turns.get(state.turnId) !== state) {
      return
    }
    if (Date.now() - state.lastActivityAt < budgetMs) {
      schedule(state)
      return
    }
    const session = deps.session()
    if (!session || session.ended || !deps.isCurrent()) {
      return
    }
    if (held(state, session)) {
      // A running tool or a waiting person is not silence; count again from now.
      noteActivity(state)
      return
    }
    void recoverSilentTurn(state, session)
  }

  const targetTurn = (params: unknown): WatchedTurnState | undefined =>
    turns.get(readCodexTurnId(params) ?? '') ?? [...turns.values()].at(-1)

  const recoverSilentTurn = async (
    state: WatchedTurnState,
    session: CodexSilentTurnSession
  ): Promise<void> => {
    if (!session.activeTurnIds?.has(state.turnId) || session.abortedTurnIds?.has(state.turnId)) {
      return
    }
    state.recovering = true
    stalledTurnIds.add(state.turnId)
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
    // A failed or unanswered interrupt falls through to the bounded wait for Codex's own end.
    await interrupt({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: interruptCodexTurn reads only connection, threadId, abortedTurnIds, and dispatchEchoes.
      session: session as CodexSession,
      threadId,
      turnId: state.turnId,
      requestTimeoutMs: interruptTimeoutMs,
      // An unanswered automatic stop must not retire a shared server other chats still use.
      exemptFromHangWatch: true
    }).catch(() => undefined)
    if (!stillCurrent()) {
      return
    }
    await session.turnOpenWaits.wait(state.turnId, confirmMs)
    if (!stillCurrent()) {
      return
    }
    // Codex never ended the turn. Ending it here would hide whatever it runs next, so it stays
    // open: sends it holds are settled once as unknown, and new ones are refused unrun.
    state.recovering = false
    state.unconfirmed = true
    stalledTurnIds.delete(state.turnId)
    const stranded = session.dispatchEchoes.endTurn(threadId, state.turnId, {
      status: 'interrupted'
    })
    deps.onStrandedSends(stranded.map(({ clientMessageId }) => clientMessageId))
  }

  const startTurn = (turnId: string, runningToolItemIds: readonly string[] = []): void => {
    if (disposed) {
      return
    }
    const existing = turns.get(turnId)
    if (existing) {
      for (const itemId of runningToolItemIds) {
        existing.activeTools.add(`item:${itemId}`)
      }
      noteActivity(existing)
      return
    }
    const state: WatchedTurnState = {
      turnId,
      activeTools: new Set(runningToolItemIds.map((itemId) => `item:${itemId}`)),
      lastActivityAt: Date.now(),
      timer: null,
      recovering: false,
      unconfirmed: false,
      stops: 0
    }
    turns.set(turnId, state)
    schedule(state)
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
        }
        return
      }
      const state = targetTurn(params)
      if (!state) {
        return
      }
      const effect = classifyCodexSilentTurnNotification(method, params)
      if (effect.kind === 'tool-started') {
        state.activeTools.add(effect.key)
        noteActivity(state)
      } else if (effect.kind === 'tool-completed') {
        if (state.activeTools.delete(effect.key) || effect.genuine) {
          noteActivity(state)
        }
      } else if (effect.kind === 'genuine-activity') {
        noteActivity(state)
      }
    },

    observeAnswer: () => {
      if (disposed) {
        return
      }
      for (const state of turns.values()) {
        noteActivity(state)
      }
    },

    noteExplicitStop: (turnId) => {
      const stopped = turnId === undefined ? [...turns.values()] : [turns.get(turnId)]
      for (const state of stopped) {
        if (!state) {
          continue
        }
        // Stop owns this turn's end and its held sends now; a refused Stop leaves a fresh budget.
        state.stops += 1
        state.recovering = false
        stalledTurnIds.delete(state.turnId)
        clearTurnTimer(state)
        noteActivity(state)
      }
    },

    takeStalledTurn: (turnId) => stalledTurnIds.delete(turnId),

    refusesSends: () => [...turns.values()].some((state) => state.unconfirmed),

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
