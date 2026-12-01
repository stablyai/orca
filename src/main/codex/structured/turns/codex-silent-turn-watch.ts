import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'
import type { KeptCodexTurn } from '../threads/codex-kept-turn-ordinals'
import { classifyCodexSilentTurnNotification } from './codex-silent-turn-activity'
import { interruptCodexTurn } from './codex-structured-turn-cancellation'

/** Bound silent open turns when the upstream stream sends only keepalives. */
export const CODEX_SILENT_TURN_BUDGET_MS = 10 * 60 * 1000
export const CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS = 10_000
export const CODEX_SILENT_TURN_CONFIRM_MS = 10_000
export const CODEX_SILENT_TURN_UNCONFIRMED_STEER_REASON =
  'provider_turn_stalled_before_acknowledgement'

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
>

const MAX_FENCED_TURNS = 64

type WatchedTurnState = {
  readonly turnId: string
  readonly activeTools: Set<string>
  readonly activePrompts: Set<string>
  timer: ReturnType<typeof setTimeout> | null
  recovering: boolean
  explicitStop: boolean
}

export type CodexSilentTurnWatch = {
  seedRunningTurn: (turnId: string, runningToolItemIds?: readonly string[]) => void
  observeNotification: (threadId: string, method: string, params: unknown) => void
  observePrompt: (threadId: string, promptKey: string, params: unknown) => void
  observePromptResolved: (promptKey: string) => void
  noteExplicitStop: (turnId?: string) => void
  takeStalledTurn: (turnId: string) => boolean
  /** False for frames of a turn this watch already ended: late output cannot reopen it. */
  admitsFrame: (params: unknown) => boolean
  dispose: () => void
}

export type CodexSilentTurnWatchDeps = {
  sessionId: string
  session: () => CodexSilentTurnSession | undefined
  isCurrent: () => boolean
  budgetMs?: number
  interruptTimeoutMs?: number
  confirmMs?: number
  interruptTurn?: typeof interruptCodexTurn
  /** Ends the turn through the session's own frame path when Codex never reports its end. */
  endTurnLocally: (threadId: string, turnId: string, message: string) => void
}

export function attachCodexSilentTurnWatch(input: {
  sessionId: string
  session: CodexSession
  sessions: ReadonlyMap<string, CodexSession>
  deps: Pick<
    CodexStructuredSessionAdapterDeps,
    'silentTurnBudgetMs' | 'silentTurnInterruptTimeoutMs' | 'silentTurnConfirmMs'
  >
  keptTurns: readonly KeptCodexTurn[]
  /** Feeds an Orca-derived frame through the same path, order and retries as Codex's own. */
  deliverLocalNotification: (method: string, params: unknown) => void
}): void {
  const { sessionId, session, sessions, deps, keptTurns, deliverLocalNotification } = input
  const watch = createCodexSilentTurnWatch({
    sessionId,
    session: () => sessions.get(sessionId),
    isCurrent: () => sessions.get(sessionId) === session && !session.ended,
    endTurnLocally: (threadId, turnId, message) =>
      deliverLocalNotification('turn/completed', {
        threadId,
        turn: { id: turnId, status: 'failed', items: [], error: { message } }
      }),
    ...(deps.silentTurnBudgetMs !== undefined ? { budgetMs: deps.silentTurnBudgetMs } : {}),
    ...(deps.silentTurnInterruptTimeoutMs !== undefined
      ? { interruptTimeoutMs: deps.silentTurnInterruptTimeoutMs }
      : {}),
    ...(deps.silentTurnConfirmMs !== undefined ? { confirmMs: deps.silentTurnConfirmMs } : {})
  })
  for (const turn of keptTurns) {
    if (turn.threadId === session.threadId && turn.status === 'inProgress') {
      watch.seedRunningTurn(
        turn.turnId,
        turn.running?.map((item) => item.itemId)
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
  const fencedTurnIds = new Set<string>()
  let disposed = false

  const clearTurnTimer = (state: WatchedTurnState): void => {
    if (state.timer !== null) {
      clearTimeout(state.timer)
      state.timer = null
    }
  }

  const paused = (state: WatchedTurnState): boolean =>
    state.activeTools.size > 0 || state.activePrompts.size > 0

  const arm = (state: WatchedTurnState): void => {
    clearTurnTimer(state)
    if (disposed || state.explicitStop || state.recovering || paused(state)) {
      return
    }
    const timer = setTimeout(() => {
      state.timer = null
      void recoverSilentTurn(state)
    }, budgetMs)
    timer.unref?.()
    state.timer = timer
  }

  const targetTurn = (params: unknown): WatchedTurnState | undefined => {
    const turnId = readCodexTurnId(params)
    return turnId ? turns.get(turnId) : [...turns.values()].at(-1)
  }

  const recoverSilentTurn = async (state: WatchedTurnState): Promise<void> => {
    if (disposed || state.explicitStop || state.recovering || paused(state)) {
      return
    }
    const session = deps.session()
    if (
      !session ||
      session.ended ||
      !deps.isCurrent() ||
      !session.activeTurnIds?.has(state.turnId) ||
      session.abortedTurnIds?.has(state.turnId)
    ) {
      return
    }
    state.recovering = true
    stalledTurnIds.add(state.turnId)
    const { fence, acquisitionGeneration, threadId } = session
    const stillCurrent = (): boolean =>
      !disposed &&
      !state.explicitStop &&
      deps.isCurrent() &&
      deps.session() === session &&
      !session.ended &&
      session.fence === fence &&
      session.acquisitionGeneration === acquisitionGeneration
    try {
      await interrupt({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: interruptCodexTurn reads only connection, threadId, abortedTurnIds, and dispatchEchoes.
        session: session as CodexSession,
        threadId,
        turnId: state.turnId,
        requestTimeoutMs: interruptTimeoutMs
      })
    } catch {
      // Fall through to bounded confirmation and fenced local settlement.
    }
    if (!stillCurrent() || !session.activeTurnIds?.has(state.turnId)) {
      return
    }
    await session.turnOpenWaits.wait(state.turnId, confirmMs)
    if (!stillCurrent() || !session.activeTurnIds?.has(state.turnId)) {
      return
    }
    // Never kill the shared server: end this turn alone, and fence its late frames.
    const minutes = Math.max(1, Math.round(budgetMs / 60_000))
    deps.endTurnLocally(
      threadId,
      state.turnId,
      `Codex sent nothing for ${minutes} minutes and did not confirm the stop. The turn was ended.`
    )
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
      arm(existing)
      return
    }
    const state: WatchedTurnState = {
      turnId,
      activeTools: new Set(runningToolItemIds.map((itemId) => `item:${itemId}`)),
      activePrompts: new Set(),
      timer: null,
      recovering: false,
      explicitStop: false
    }
    turns.set(turnId, state)
    arm(state)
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
          if (state.recovering) {
            fencedTurnIds.add(turnId)
            for (const oldest of fencedTurnIds) {
              if (fencedTurnIds.size <= MAX_FENCED_TURNS) {
                break
              }
              fencedTurnIds.delete(oldest)
            }
          }
        }
        return
      }
      const state = targetTurn(params)
      if (!state || state.explicitStop || state.recovering) {
        return
      }
      const effect = classifyCodexSilentTurnNotification(method, params)
      if (effect.kind === 'tool-started') {
        state.activeTools.add(effect.key)
        clearTurnTimer(state)
      } else if (effect.kind === 'tool-completed') {
        const wasTool = state.activeTools.delete(effect.key)
        if (wasTool || effect.genuine) {
          arm(state)
        }
      } else if (effect.kind === 'prompt-resolved') {
        if (state.activePrompts.delete(effect.key)) {
          arm(state)
        }
      } else if (effect.kind === 'genuine-activity') {
        arm(state)
      }
    },

    observePrompt: (threadId, promptKey, params) => {
      const session = disposed ? undefined : deps.session()
      const state = !session || threadId !== session.threadId ? undefined : targetTurn(params)
      if (!state || state.explicitStop || state.recovering) {
        return
      }
      state.activePrompts.add(promptKey)
      clearTurnTimer(state)
    },

    observePromptResolved: (promptKey) => {
      if (disposed) {
        return
      }
      for (const state of turns.values()) {
        if (state.activePrompts.delete(promptKey)) {
          arm(state)
        }
      }
    },

    noteExplicitStop: (turnId) => {
      if (turnId !== undefined) {
        const state = turns.get(turnId)
        if (state) {
          state.explicitStop = true
          clearTurnTimer(state)
        }
        stalledTurnIds.delete(turnId)
        return
      }
      for (const state of turns.values()) {
        state.explicitStop = true
        clearTurnTimer(state)
      }
      stalledTurnIds.clear()
    },

    takeStalledTurn: (turnId) => stalledTurnIds.delete(turnId),

    admitsFrame: (params) => {
      const turnId = readCodexTurnId(params)
      return !turnId || !fencedTurnIds.has(turnId)
    },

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
