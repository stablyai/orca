import {
  isAcpReadySession,
  type AcpStructuredChild
} from '../session/children/acp-structured-child'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { acpModeTakesLive, acpRunningPermission } from '../options/acp-live-permission-mode'
import {
  acpDeferredPermissionHooks,
  applyAcpPermissionModeWithDeferral,
  hasDeferredAcpPermissionMode,
  type AcpDeferredPermissionHooks
} from '../options/acp-deferred-permission-mode'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'

type AcpStoppableSession = Pick<AcpStructuredSession, 'connection' | 'lane' | 'prompts' | 'turns'>

function acpTurnInFlight(session: AcpStoppableSession): boolean {
  return session.turns.running || session.lane.openTurnId !== null
}

/** Stop reaches a running turn, held steers, or requests from the agent's own work. */
export function acpStopHasWork(session: AcpStoppableSession): boolean {
  return acpTurnInFlight(session) || session.turns.holdsSteers || session.prompts.size > 0
}

/** Do not await the cancel write; grace expiry must still close an unresponsive child. */
export function interruptAcpTurn(session: AcpStoppableSession): void {
  session.turns.stop(Date.now())
  // An open request means the agent's own work is waiting on the person.
  if (!acpTurnInFlight(session) && session.prompts.size === 0) {
    return
  }
  session.prompts.withdrawAll()
  void session.connection.cancel().catch(() => undefined)
  session.lane.agentTurn.end('cancelled')
}

/** Wait for turn completion or grace expiry using the Date.now clock. */
export async function awaitAcpTurnEnd(
  session: AcpStoppableSession,
  stoppedAt: number,
  graceMs: number,
  signal?: AbortSignal
): Promise<void> {
  const waiting = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const elapsed = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, stoppedAt + graceMs - Date.now()))
  })
  const turnId = session.lane.openTurnId
  try {
    await waitForPromiseWithSignal(
      Promise.race([
        Promise.all([
          session.turns.whenIdle(waiting.signal),
          turnId === null ? undefined : session.lane.whenTurnLeaves(turnId, waiting.signal)
        ]),
        elapsed
      ]),
      signal
    )
  } finally {
    clearTimeout(timer)
    waiting.abort()
  }
}

/** Reuse an earlier Stop's grace deadline rather than starting a new one. */
export async function windDownAcpTurn(
  session: AcpStoppableSession,
  graceMs: number
): Promise<void> {
  const { connection, turns } = session
  if (connection.exited || connection.closed || !acpTurnInFlight(session)) {
    return
  }
  if (turns.stoppedAt === null) {
    interruptAcpTurn(session)
  }
  await awaitAcpTurnEnd(session, turns.stoppedAt ?? Date.now(), graceMs)
}

export async function settleAcpPermissionTransition(
  session: AcpStructuredSession,
  input: Parameters<NonNullable<StructuredAgentSessionAdapter['settlePermissionTransition']>>[0],
  graceMs: number,
  deferredHooks?: AcpDeferredPermissionHooks
): Promise<boolean> {
  input.signal?.throwIfAborted()
  if (session.fence !== input.fence || session.closeRequested) {
    return false
  }
  // A pick the agent already applied live needs no stop.
  if (acpRunningPermission(session) === input.mode) {
    return true
  }
  const settled = () =>
    !session.ended &&
    !session.closeRequested &&
    !session.turns.running &&
    !session.turns.holdsSteers &&
    session.lane.openTurnId === null
  // A kept or live-switchable agent takes the chat's mode in place where it can.
  if (acpModeTakesLive(session, input.mode)) {
    const write = () =>
      applyAcpPermissionModeWithDeferral(
        session,
        input.mode,
        { timeoutMs: graceMs },
        deferredHooks
      ).catch(() => {})
    await write()
    input.signal?.throwIfAborted()
    if (acpRunningPermission(session) === input.mode) {
      return true
    }
    if (hasDeferredAcpPermissionMode(session, input.mode)) {
      // Cancel an Orca-owned turn and retry once; an external gateway turn cannot be fixed by a restart.
      if (!acpTurnInFlight(session)) {
        return false
      }
      session.turns.interruptForPermissionTransition()
      await awaitAcpTurnEnd(session, Date.now(), graceMs, input.signal)
      if (!settled()) {
        return false
      }
      await write()
      input.signal?.throwIfAborted()
      return acpRunningPermission(session) === input.mode
    }
  }
  session.turns.interruptForPermissionTransition()
  await awaitAcpTurnEnd(session, Date.now(), graceMs, input.signal)
  return settled()
}

export function requestEndWait(
  sessionFor: (id: string) => AcpStructuredChild | undefined,
  graceMs: () => number
): NonNullable<StructuredAgentSessionAdapter['awaitStoppedRequestEnd']> {
  return async (id, at) => {
    const session = sessionFor(id)
    if (isAcpReadySession(session)) {
      await awaitAcpTurnEnd(session, at, graceMs())
    }
  }
}

export function acpPermissionTransition(
  sessionFor: (id: string) => AcpStructuredSession,
  graceMs: () => number,
  depsFor?: () => AcpStructuredSessionAdapterDeps
): NonNullable<StructuredAgentSessionAdapter['settlePermissionTransition']> {
  return (input) => {
    const session = sessionFor(input.sessionId)
    const hooks = depsFor ? acpDeferredPermissionHooks(session, depsFor()) : undefined
    return settleAcpPermissionTransition(session, input, graceMs(), hooks)
  }
}
