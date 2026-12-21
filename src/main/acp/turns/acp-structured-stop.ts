import {
  isAcpReadySession,
  type AcpStructuredChild
} from '../session/children/acp-structured-child'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { AcpPromptCancel } from '../acp-dialects/acp-dialect'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import {
  acpModeTakesLive,
  acpPermissionPickVersion,
  acpRunningPermission,
  type LivePermissionSession
} from '../options/acp-live-permission-mode'
import {
  acpDeferredPermissionHooks,
  applyAcpPermissionModeWithDeferral,
  flushDeferredAcpPermissionMode,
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
export function interruptAcpTurn(
  session: AcpStoppableSession,
  reason: Exclude<AcpPromptCancel, 'steer'> = 'stop'
): void {
  session.turns.stop(Date.now(), reason)
  // An open request means the agent's own work is waiting on the person.
  if (!acpTurnInFlight(session) && session.prompts.size === 0) {
    return
  }
  session.prompts.withdrawAll(reason === 'close' ? 'agentEnded' : 'turnEnded')
  void session.connection.cancel().catch(() => undefined)
  session.lane.agentTurn.end('cancelled', reason)
}

const waitingForAnswer = new WeakSet<LivePermissionSession>()

/** The agent confirmed a mode, then moved off it with no pick since (e.g. into plan mode), or a
 *  message still waits for that answer to end. */
export function acpAgentLeftMode(session: LivePermissionSession): boolean {
  const mode = session.confirmedPermission
  return (
    waitingForAnswer.has(session) || (mode !== undefined && acpRunningPermission(session) !== mode)
  )
}

/** Wait for turn completion or grace expiry using the Date.now clock; null grace never expires. */
export async function awaitAcpTurnEnd(
  session: AcpStoppableSession,
  stoppedAt: number,
  graceMs: number | null,
  signal?: AbortSignal
): Promise<void> {
  const waiting = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const elapsed = new Promise<void>((resolve) => {
    if (graceMs !== null) {
      timer = setTimeout(resolve, Math.max(0, stoppedAt + graceMs - Date.now()))
    }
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
    interruptAcpTurn(session, 'close')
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
  const agentLeft = acpAgentLeftMode(session)
  // A pick clears the agent's confirmed mode, so mail would otherwise join the answer meanwhile.
  const holdingMail = async <T>(run: () => Promise<T>): Promise<T> => {
    if (agentLeft) {
      waitingForAnswer.add(session)
    }
    try {
      return await run()
    } finally {
      waitingForAnswer.delete(session)
    }
  }
  // Lets that answer finish; each chat delivers one message at a time, so only this one waits.
  const answerEnded = async (): Promise<boolean | null> => {
    if (!agentLeft) {
      return null
    }
    const pick = acpPermissionPickVersion(session)
    await holdingMail(() => awaitAcpTurnEnd(session, Date.now(), null, input.signal))
    // The caller re-reads a newer pick.
    return acpPermissionPickVersion(session) === pick ? null : settled()
  }
  // A kept or live-switchable agent takes the chat's mode in place where it can.
  if (acpModeTakesLive(session, input.mode)) {
    const beforePick = acpPermissionPickVersion(session)
    await holdingMail(() =>
      applyAcpPermissionModeWithDeferral(session, input.mode, { timeoutMs: graceMs }, deferredHooks)
    ).catch(() => {})
    input.signal?.throwIfAborted()
    const expectedPick = session.spec.permissionModeConfig ? beforePick + 1 : beforePick
    // A newer permission pick superseded this transition while it was writing.
    if (acpPermissionPickVersion(session) !== expectedPick) {
      return false
    }
    if (acpRunningPermission(session) === input.mode) {
      return true
    }
    if (hasDeferredAcpPermissionMode(session, input.mode)) {
      // Cancel an Orca-owned turn and retry once; an external gateway turn cannot be fixed by a restart.
      if (!acpTurnInFlight(session)) {
        return false
      }
      const ended = await answerEnded()
      if (ended !== null) {
        return ended
      }
      session.turns.interruptForPermissionTransition()
      await awaitAcpTurnEnd(session, Date.now(), graceMs, input.signal)
      if (!settled() || acpPermissionPickVersion(session) !== expectedPick) {
        return false
      }
      await flushDeferredAcpPermissionMode(session, { timeoutMs: graceMs }).catch(() => {})
      input.signal?.throwIfAborted()
      return (
        acpPermissionPickVersion(session) === expectedPick &&
        acpRunningPermission(session) === input.mode
      )
    }
  }
  const ended = await answerEnded()
  if (ended !== null) {
    return ended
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
