import type { DaemonCreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import type { DaemonPtyRouterExitEvent } from '../../protocol/daemon-pty-router-events'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { createPtyExitPayload, emitPtyListeners } from './daemon-pty-listener-emission'
import type { ExitEvent } from '../../protocol/daemon-stream-events'
import type { BufferedSpawnExit } from './daemon-pty-runtime-state'

export function bufferedSpawnExit(payload: ExitEvent['payload']): BufferedSpawnExit {
  const { code, incarnationId, cause, completedOutput } = payload
  return {
    code,
    ...(incarnationId ? { incarnationId } : {}),
    ...(cause ? { cause } : {}),
    ...(completedOutput ? { completedOutput } : {})
  }
}

/** A program's exit buffered while an earlier incarnation was current never reached the listeners. */
export function replayUndeliveredProgramExit(
  sessionId: string,
  result: DaemonCreateOrAttachResult,
  exit: BufferedSpawnExit,
  listeners: readonly ((payload: DaemonPtyRouterExitEvent) => void)[]
): void {
  if (result.programSession && !exit.delivered) {
    exit.delivered = true
    emitPtyListeners(listeners, (listener) => listener(createPtyExitPayload(sessionId, exit)))
  }
}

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
