import type { DaemonCreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import type { DaemonPtyRouterExitEvent } from '../../protocol/daemon-pty-router-events'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { createPtyExitPayload, emitPtyListeners } from './daemon-pty-listener-emission'

/** A program that ended before the daemon could publish it: deliver its owner-captured exit. */
export function replayProgramExitedDuringStart(
  sessionId: string,
  result: DaemonCreateOrAttachResult,
  sinks: {
    exit: readonly ((payload: DaemonPtyRouterExitEvent) => void)[]
    clear: (code: number) => void
  }
): PtySpawnResult | null {
  const exited = result.exitedDuringStart
  if (!exited) {
    return null
  }
  const { code, cause, output } = exited
  sinks.clear(code)
  const incarnation = result.incarnationId ? { incarnationId: result.incarnationId } : {}
  emitPtyListeners(sinks.exit, (listener) =>
    listener(
      createPtyExitPayload(sessionId, { code, ...incarnation, cause, completedOutput: output })
    )
  )
  return {
    id: sessionId,
    exitedBeforeSpawnReply: true,
    exitCode: code,
    ...(cause ? { exitCause: cause } : {}),
    ...incarnation
  }
}
