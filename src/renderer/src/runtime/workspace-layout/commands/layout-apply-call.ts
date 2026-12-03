// The `layout.apply` call itself: one intent to a main, answered once the frame holding it is in.
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  afterLayoutFrame,
  layoutFramePositionKey
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { LayoutApplyReply } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from './layout-apply-send'

/** `answer` gets the reply once the frame holding it is in, or null when the call failed; `replied` runs as the reply arrives. */
export function callLayoutApply(
  target: RuntimeClientTarget,
  worktreeId: string,
  command: WindowLayoutCommand,
  answer: (reply: LayoutApplyReply | null) => void,
  replied?: () => void,
  call?: () => Promise<LayoutApplyReply>
): void {
  // TEMP(tab_closed trace): remove before merge.
  const traceIds = JSON.stringify(
    'tabId' in command ? command.tabId : 'tabIds' in command ? command.tabIds : null
  )
  console.info(`TRACE send ${command.type} ${traceIds} via ${call ? 'call' : 'layout.apply'}`)
  void (
    call?.() ??
    callRuntimeRpc<LayoutApplyReply>(target, 'layout.apply', {
      command: { ...command, workspace: worktreeId }
    })
  )
    .then(
      (reply) => {
        console.info(
          `TRACE reply ${command.type} ${traceIds} ${JSON.stringify(reply).slice(0, 160)}`
        )
        replied?.()
        afterLayoutFrame(reply.frameSeq, () => answer(reply), layoutFramePositionKey(target))
      },
      (error: unknown) => {
        // Thrown writes roll back; indeterminate disk writes may leave minted panes main’s frames draw. Never replay a possibly applied intent.
        console.warn(`[layout-owner] ${command.type} refused: call_failed`, errorMessage(error))
        answer(null)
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
