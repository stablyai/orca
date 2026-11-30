import type { DaemonCreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import type {
  DaemonPtyRouterDataEvent,
  DaemonPtyRouterExitEvent
} from '../../protocol/daemon-pty-router-events'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { createPtyExitPayload, emitPtyListeners } from './daemon-pty-listener-emission'

/** A program that ended before the daemon could publish it: replay its kept last screen and exit
 *  as the stream would have, so the runtime's model of the pane holds what it printed. */
export function replayProgramExitedDuringStart(
  sessionId: string,
  result: DaemonCreateOrAttachResult,
  sinks: {
    data: readonly ((payload: DaemonPtyRouterDataEvent) => void)[]
    exit: readonly ((payload: DaemonPtyRouterExitEvent) => void)[]
    clear: (code: number) => void
  }
): PtySpawnResult | null {
  const exited = result.exitedDuringStart
  if (!exited) {
    return null
  }
  const { code, cause, output } = exited
  const data = output.truncated
    ? `${output.data}\r\n(Earlier output was truncated.)\r\n`
    : output.data
  if (data) {
    emitPtyListeners(sinks.data, (listener) => listener({ id: sessionId, data }))
  }
  sinks.clear(code)
  const incarnation = result.incarnationId ? { incarnationId: result.incarnationId } : {}
  emitPtyListeners(sinks.exit, (listener) =>
    listener(createPtyExitPayload(sessionId, { code, ...incarnation, ...(cause ? { cause } : {}) }))
  )
  return {
    id: sessionId,
    exitedBeforeSpawnReply: true,
    exitCode: code,
    ...(cause ? { exitCause: cause } : {}),
    ...incarnation
  }
}
