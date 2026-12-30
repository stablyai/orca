// The `layout.apply` call itself: one intent to a main, answered once the frame holding it is in.
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  afterLayoutFrame,
  layoutFramePositionKey
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import {
  RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE,
  RUNTIME_ENVIRONMENT_WAKING_ERROR_CODE
} from '../../../../../shared/remote-runtime/recipe-vm-wake'
import { RUNTIME_IDLE_STOPPED_ERROR_CODE } from '#shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { LayoutApplyReply } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { LayoutApplyHandlers, WindowLayoutCommand } from './layout-apply-send'

/** Both refusals are raised before the host gets the intent, so it was never applied: safe to resend. */
function unsentRefusal(error: unknown): 'vm-asleep' | 'idle-stopped' | null {
  if (hasRuntimeRpcErrorCode(error, RUNTIME_IDLE_STOPPED_ERROR_CODE)) {
    return 'idle-stopped'
  }
  return error instanceof RuntimeRpcCallError &&
    (error.code === RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE ||
      error.code === RUNTIME_ENVIRONMENT_WAKING_ERROR_CODE)
    ? 'vm-asleep'
    : null
}

export function layoutCommandForWire(command: WindowLayoutCommand) {
  return command.type === 'setGroupRatios' && command.ratios.some((intent) => intent.drawn)
    ? { ...command, type: 'setDrawnGroupRatios' as const }
    : command
}

/** `answer` gets the reply once the frame holding it is in, or null when the call failed; `replied` runs as the reply arrives. */
export function callLayoutApply(
  target: RuntimeClientTarget,
  worktreeId: string,
  command: WindowLayoutCommand,
  answer: (reply: LayoutApplyReply | null) => void,
  replied?: () => void,
  call?: () => Promise<LayoutApplyReply>,
  positionKey?: string,
  awaitHost?: LayoutApplyHandlers['awaitHost']
): void {
  let runtimeId: string | undefined
  void (
    call?.() ??
    callRuntimeRpc<RpcResultByMethod['layout.apply']>(
      target,
      'layout.apply',
      { command: { ...layoutCommandForWire(command), workspace: worktreeId } },
      ...(target.kind === 'environment'
        ? [{ answeredBy: (answering: string) => void (runtimeId = answering) }]
        : [])
    )
  )
    .then(
      (reply) => {
        replied?.()
        afterLayoutFrame(
          reply.frameSeq,
          () => answer(reply),
          positionKey ?? layoutFramePositionKey(target),
          undefined,
          runtimeId
        )
      },
      (error: unknown) => {
        // Thrown writes roll back; indeterminate disk writes may leave minted panes main’s frames draw. Never replay a possibly applied intent.
        const fail = (): void => {
          console.warn(`[layout-owner] ${command.type} refused: call_failed`, errorMessage(error))
          answer(null)
        }
        const unsent = unsentRefusal(error)
        if (awaitHost && target.kind === 'environment' && unsent) {
          const resend = (): void =>
            callLayoutApply(
              target,
              worktreeId,
              command,
              answer,
              replied,
              call,
              positionKey,
              awaitHost
            )
          awaitHost(target.environmentId, unsent, (up) => (up ? resend() : fail()))
          return
        }
        fail()
      }
    )
    // A throwing handler is not a failed call; it must not run the fallback too.
    .catch((error: unknown) => {
      console.warn(`[layout-owner] ${command.type} handler threw:`, errorMessage(error))
    })
}

function errorMessage(error: unknown): unknown {
  return error instanceof Error ? error.message : error
}
