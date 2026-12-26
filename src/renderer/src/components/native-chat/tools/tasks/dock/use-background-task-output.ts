import { useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  AGENT_SESSION_BACKGROUND_TASK_OUTPUT_METHOD,
  isBackgroundTaskOutputId,
  type BackgroundTaskOutputText
} from '#shared/agent-session/background-tasks/background-task-output-file'

const LIVE_READ_MS = 1_000

/** An older host does not know the method, and one that refuses it keeps refusing. */
function isFinalRefusal(error: unknown): boolean {
  return (
    hasRuntimeRpcErrorCode(error, 'method_not_found') || hasRuntimeRpcErrorCode(error, 'forbidden')
  )
}

/** The end of a background command's log, read again every second while it runs and once more when
 *  it ends, so the finished log is whole. Null while nothing has been read. */
export function useBackgroundTaskOutput(
  taskId: string,
  running: boolean,
  sessionId: string,
  target: RuntimeClientTarget
): BackgroundTaskOutputText | null {
  const [output, setOutput] = useState<BackgroundTaskOutputText | null>(null)
  useEffect(() => {
    if (!isBackgroundTaskOutputId(taskId)) {
      return undefined
    }
    let stopped = false
    let refused = false
    let reading = false
    let revision: string | undefined
    const read = (): void => {
      // A slow host never stacks reads.
      if (reading || refused) {
        return
      }
      reading = true
      void callRuntimeRpc(
        target,
        AGENT_SESSION_BACKGROUND_TASK_OUTPUT_METHOD,
        { sessionId, taskId, ...(revision ? { revision } : {}) },
        { background: true }
      )
        .then(
          (next) => {
            // A log that went away keeps what was read of it.
            if (!stopped && next.status === 'read') {
              revision = next.revision
              setOutput({ text: next.text, truncated: next.truncated })
            }
          },
          (error: unknown) => {
            refused = isFinalRefusal(error)
          }
        )
        .finally(() => {
          reading = false
        })
    }
    const stop = running
      ? installWindowVisibilityInterval({
          run: read,
          intervalMs: LIVE_READ_MS,
          slowWhileUnfocused: true
        })
      : read()
    return () => {
      stopped = true
      stop?.()
    }
  }, [running, sessionId, target, taskId])
  return output
}
