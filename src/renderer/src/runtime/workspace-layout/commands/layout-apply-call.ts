// The `layout.apply` call itself: one intent to a main, answered once the frame holding it is in.
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  afterLayoutFrame,
  layoutFramePositionKey
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE,
  RUNTIME_ENVIRONMENT_WAKING_ERROR_CODE
} from '../../../../../shared/remote-runtime/recipe-vm-wake'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { LayoutApplyReply } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { LayoutApplyHandlers, WindowLayoutCommand } from './layout-apply-send'

/** A VM wake refusal is raised before the host dials, so the intent was never applied: safe to resend. */
function isRecipeVmWakeRefusal(error: unknown): boolean {
  return (
    error instanceof RuntimeRpcCallError &&
    (error.code === RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE ||
      error.code === RUNTIME_ENVIRONMENT_WAKING_ERROR_CODE)
  )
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
  server?: { readonly route: { readonly environmentId: string }; readonly viaDesktopMain?: true },
  awaitVm?: LayoutApplyHandlers['awaitVm']
): void {
  const workspaceHostId = server?.viaDesktopMain
    ? toRuntimeExecutionHostId(server.route.environmentId)
    : undefined
  void (
    call?.() ??
    callRuntimeRpc<LayoutApplyReply>(target, 'layout.apply', {
      command: { ...layoutCommandForWire(command), workspace: worktreeId },
      ...(workspaceHostId ? { workspaceHostId } : {})
    })
  )
    .then(
      (reply) => {
        replied?.()
        afterLayoutFrame(
          reply.frameSeq,
          () => answer(reply),
          server?.route.environmentId ?? layoutFramePositionKey(target)
        )
      },
      (error: unknown) => {
        // Thrown writes roll back; indeterminate disk writes may leave minted panes main’s frames draw. Never replay a possibly applied intent.
        const fail = (): void => {
          console.warn(`[layout-owner] ${command.type} refused: call_failed`, errorMessage(error))
          answer(null)
        }
        if (awaitVm && target.kind === 'environment' && isRecipeVmWakeRefusal(error)) {
          const resend = (): void =>
            callLayoutApply(target, worktreeId, command, answer, replied, call, server, awaitVm)
          awaitVm(target.environmentId, (up) => (up ? resend() : fail()))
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
