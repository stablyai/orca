// The `layout.apply` call itself: one intent to a main, answered once the frame holding it is in.
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  afterLayoutFrame,
  layoutFramePositionKey
} from '@/runtime/workspace-layout/frames/layout-frame-position'
import {
  RECIPE_VM_OPEN_HOLD_MS,
  RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE,
  RUNTIME_ENVIRONMENT_WAKING_ERROR_CODE
} from '../../../../../shared/remote-runtime/recipe-vm-wake'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { LayoutApplyReply } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from './layout-apply-send'

const START_PANE_WAKE_RETRY_DELAY_MS = 1_000
/** Matches the host's own hold for a workspace open: a wake past this is a failed wake. */
const START_PANE_WAKE_RETRY_BUDGET_MS = RECIPE_VM_OPEN_HOLD_MS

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
  positionKey?: string
): void {
  if (command.type === 'startPane' && !call) {
    sendStartPaneRetryingOnVmWake(target, worktreeId, command, answer, replied, positionKey)
    return
  }
  void (
    call?.() ??
    callRuntimeRpc<LayoutApplyReply>(target, 'layout.apply', {
      command: { ...layoutCommandForWire(command), workspace: worktreeId }
    })
  )
    .then(
      (reply) => {
        replied?.()
        afterLayoutFrame(
          reply.frameSeq,
          () => answer(reply),
          positionKey ?? layoutFramePositionKey(target)
        )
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

/** The sidebar mounts panes before the VM's wake finishes; the host refuses `layout.apply` with
 *  asleep/waking before dialling, so the pane holds and the same start is sent again until the VM
 *  is up (or the wake budget runs out, which behaves like today). */
function sendStartPaneRetryingOnVmWake(
  target: RuntimeClientTarget,
  worktreeId: string,
  command: WindowLayoutCommand,
  answer: (reply: LayoutApplyReply | null) => void,
  replied?: () => void,
  positionKey?: string
): void {
  const deadline = Date.now() + START_PANE_WAKE_RETRY_BUDGET_MS
  const attempt = (): void => {
    void callRuntimeRpc<LayoutApplyReply>(target, 'layout.apply', {
      command: { ...layoutCommandForWire(command), workspace: worktreeId }
    })
      .then(
        (reply) => {
          replied?.()
          afterLayoutFrame(
            reply.frameSeq,
            () => answer(reply),
            positionKey ?? layoutFramePositionKey(target)
          )
        },
        (error: unknown) => {
          if (isRecipeVmWakeRefusal(error) && Date.now() < deadline) {
            setTimeout(attempt, START_PANE_WAKE_RETRY_DELAY_MS)
            return
          }
          console.warn(`[layout-owner] ${command.type} refused: call_failed`, errorMessage(error))
          answer(null)
        }
      )
      .catch((error: unknown) => {
        console.warn(`[layout-owner] ${command.type} handler threw:`, errorMessage(error))
      })
  }
  attempt()
}

function errorMessage(error: unknown): unknown {
  return error instanceof Error ? error.message : error
}
