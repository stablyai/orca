// The `layout.apply` call itself: one intent to a main, answered once the frame holding it is in.
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { PLUGIN_TAB_FRAME_WAIT_MS } from '../../../../../shared/plugins/view/plugin-view-protocol'
import {
  afterLayoutFrame,
  layoutFramePositionKey
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { LayoutApplyReply } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from './layout-apply-send'

/** `answer` runs after the frame wait, or gets null on failure. `replied` runs as the reply arrives. */
export function callLayoutApply(
  target: RuntimeClientTarget,
  worktreeId: string,
  command: WindowLayoutCommand,
  answer: (reply: LayoutApplyReply | null) => void,
  replied?: () => void,
  call?: () => Promise<LayoutApplyReply>,
  positionKey?: string
): void {
  void (
    call?.() ??
    callRuntimeRpc<LayoutApplyReply>(target, 'layout.apply', {
      command: { ...command, workspace: worktreeId }
    })
  )
    .then(
      async (reply) => {
        replied?.()
        const key = positionKey ?? layoutFramePositionKey(target)
        if (command.type === 'openPluginPanelTab') {
          await waitForPanelFrame(reply.frameSeq, key)
          answer(reply)
          return
        }
        afterLayoutFrame(reply.frameSeq, () => answer(reply), key)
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

// Keep resync alive if unrelated progress resets the stall timer past the caller's deadline.
function waitForPanelFrame(seq: number | undefined, key: string): Promise<void> {
  return new Promise<void>((resolve) => {
    const deadline = setTimeout(resolve, PLUGIN_TAB_FRAME_WAIT_MS)
    afterLayoutFrame(
      seq,
      () => {
        clearTimeout(deadline)
        resolve()
      },
      key
    )
  })
}

function errorMessage(error: unknown): unknown {
  return error instanceof Error ? error.message : error
}
