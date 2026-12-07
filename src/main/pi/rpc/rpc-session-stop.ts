import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { PiRpcSession } from './rpc-session'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

export async function cancelPiRpcTurn(
  session: PiRpcSession,
  input: Parameters<StructuredAgentSessionAdapter['cancelTurn']>[0]
): ReturnType<StructuredAgentSessionAdapter['cancelTurn']> {
  const turnId = await (input.resolveLiveTurnId?.() ?? session.lane.openTurnId)
  if (input.turnId !== undefined && input.turnId !== turnId) {
    return { cancelled: false }
  }
  if (!turnId && !session.turns.holdsDispatch && !session.memoryFlush?.running) {
    return { cancelled: false }
  }
  session.memoryFlush?.cancel()
  session.turns.stop()
  session.dialogs.cancelAll()
  await session.connection.request('abort', {}, { timeoutMs: 2_000 })
  return { cancelled: true, ...(turnId ? { turnId } : {}) }
}

export async function awaitPiStoppedRequestEnd(
  session: PiRpcSession | undefined,
  at: number,
  logger: StructuredAgentSessionLogger
): Promise<void> {
  const turn = session?.lane.openTurnId
  if (!session) {
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    if (turn) {
      await Promise.race([
        session.lane.whenTurnLeaves(turn),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.max(0, at + 2_000 - Date.now()))
          timer.unref()
        })
      ])
    }
  } finally {
    clearTimeout(timer)
  }
  try {
    await session.connection.request('get_state', {}, { timeoutMs: 1_000 })
  } catch (error) {
    logger.warn('Pi checkpoint could not be read before stopping', {
      scope: 'pi-stop-checkpoint',
      sessionId: session?.input.identity.sessionId,
      error
    })
  }
}
