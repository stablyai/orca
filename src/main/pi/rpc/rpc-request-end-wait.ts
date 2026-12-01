import type { PiRpcSession, PiRpcSessionDeps } from './rpc-session'

export async function awaitPiStoppedRequestEnd(
  sessions: ReadonlyMap<string, PiRpcSession>,
  deps: Pick<PiRpcSessionDeps, 'logger'>,
  id: string,
  at: number
): Promise<void> {
  const session = sessions.get(id)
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
    deps.logger.warn('Pi checkpoint could not be read before stopping', {
      scope: 'pi-stop-checkpoint',
      sessionId: id,
      error
    })
  }
}
