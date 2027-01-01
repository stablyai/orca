import type { AgentSessionCancelOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-stop'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { CODEX_NO_ACTIVE_TURN_TO_INTERRUPT } from '../../app-server/codex-app-server-request-error'
import type { CodexDispatchEchoes } from './codex-structured-dispatch-echo'
import {
  codexThreadStoppedRunning,
  readCodexThreadId,
  readCodexTurnId
} from '../../app-server/codex-structured-thread-facts'

/** Waits share the eviction budget with provider close; overruns leave lease settlement to recovery. */
export const CODEX_TURN_OPEN_WAIT_MS = 5_000

export type CodexTurnOpenWaits = {
  /** Wake on turn boundaries, idle/systemError, child exit or the deadline, if any. */
  wait: (turnId: string, withinMs?: number) => Promise<void>
  observe: (threadId: string, method: string, params: unknown) => void
  releaseAll: () => void
}

export function createCodexTurnOpenWaits(): CodexTurnOpenWaits {
  const waits = new Map<() => void, string>()
  const release = (turnId?: string): void => {
    for (const [endWait, waitedTurnId] of waits) {
      if (turnId === undefined || waitedTurnId === turnId) {
        endWait()
      }
    }
  }
  return {
    wait: (turnId, withinMs) =>
      new Promise<void>((resolve) => {
        const endWait = (): void => {
          clearTimeout(bound)
          waits.delete(endWait)
          resolve()
        }
        const bound = withinMs === undefined ? undefined : setTimeout(endWait, withinMs)
        // Pending Stops must not keep the process alive at quit.
        bound?.unref?.()
        waits.set(endWait, turnId)
      }),
    observe: (threadId, method, params) => {
      if ((readCodexThreadId(params) ?? threadId) !== threadId) {
        return
      }
      if (method === 'thread/status/changed' && codexThreadStoppedRunning(params)) {
        release()
        return
      }
      const turnId = readCodexTurnId(params)
      if (turnId && (method === 'turn/started' || method === 'turn/completed')) {
        release(turnId)
      }
    },
    releaseAll: () => release()
  }
}

/** Until the turn ends or the child exits; only the caller's signal ends it sooner. */
export async function waitForCodexTurnEnd(
  session: {
    ended?: boolean
    activeTurnIds?: ReadonlySet<string>
    turnOpenWaits: Pick<CodexTurnOpenWaits, 'wait'>
  },
  turnId: string,
  signal?: AbortSignal
): Promise<void> {
  while (!session.ended && session.activeTurnIds?.has(turnId)) {
    await waitForPromiseWithSignal(session.turnOpenWaits.wait(turnId), signal)
  }
}

export type CodexStopTarget = { turnId: string } | { opening: string } | null

type CodexOpeningTurnSession = {
  threadId: string
  activeTurnIds?: ReadonlySet<string>
  dispatchEchoes: Pick<
    CodexDispatchEchoes,
    'answeredUnopenedTurn' | 'leftUnopened' | 'answeredTurnLeftUnopened'
  >
  turnOpenWaits: Pick<CodexTurnOpenWaits, 'wait'>
}

/** Timed-out opening turns remain Stop targets until opened or ended. */
export function codexStopTarget(session: CodexOpeningTurnSession): CodexStopTarget {
  const running = [...(session.activeTurnIds ?? [])].at(-1)
  if (running) {
    return { turnId: running }
  }
  const open = session.activeTurnIds ?? new Set<string>()
  const opening =
    session.dispatchEchoes.answeredUnopenedTurn(session.threadId, open) ??
    session.dispatchEchoes.answeredTurnLeftUnopened(session.threadId, open)
  return opening ? { opening } : null
}

/** Interrupt immediately; retry once after opening if Codex reports no active turn. */
export async function interruptOpeningCodexTurn(
  session: CodexOpeningTurnSession,
  turnId: string,
  interrupt: () => Promise<AgentSessionCancelOutcome>,
  stillCurrent: () => boolean,
  deadline?: number
): Promise<AgentSessionCancelOutcome> {
  const open = (): ReadonlySet<string> => session.activeTurnIds ?? new Set<string>()
  const first = await interrupt()
  if (
    first.cancelled ||
    first.refusal?.detail?.text.trim().toLowerCase() !== CODEX_NO_ACTIVE_TURN_TO_INTERRUPT
  ) {
    return first
  }
  if (!stillCurrent()) {
    return { cancelled: false }
  }
  const opened = (): boolean => open().has(turnId)
  const stillOpening = (): boolean => {
    const target = codexStopTarget(session)
    return target !== null && 'opening' in target && target.opening === turnId
  }
  if (!opened() && stillOpening()) {
    const remaining = Math.min(CODEX_TURN_OPEN_WAIT_MS, (deadline ?? Infinity) - Date.now())
    if (remaining > 0) {
      await session.turnOpenWaits.wait(turnId, remaining)
    }
    if (!stillCurrent()) {
      return { cancelled: false }
    }
  }
  if (opened()) {
    return interrupt()
  }
  if (!stillOpening()) {
    return { cancelled: false }
  }
  // An unopened turn may still run, so the host must close the child.
  return { cancelled: false, refusal: { turnMayOpen: true } }
}

/** Pre-0.148 steering needs an opened turn; wait once per answered turn. */
export async function codexRunningOrOpeningTurn(
  session: CodexOpeningTurnSession,
  signal?: AbortSignal
): Promise<string | null> {
  const running = [...(session.activeTurnIds ?? [])].at(-1)
  if (running) {
    return running
  }
  const answered = session.dispatchEchoes.answeredUnopenedTurn(
    session.threadId,
    session.activeTurnIds ?? new Set<string>()
  )
  if (!answered) {
    return null
  }
  await waitForPromiseWithSignal(
    session.turnOpenWaits.wait(answered, CODEX_TURN_OPEN_WAIT_MS),
    signal
  )
  if (session.activeTurnIds?.has(answered)) {
    return answered
  }
  // Avoid repeating this wait; a later turn/started still establishes a running turn.
  session.dispatchEchoes.leftUnopened(session.threadId, answered)
  return null
}
