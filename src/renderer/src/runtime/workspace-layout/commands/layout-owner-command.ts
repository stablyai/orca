import { useAppStore } from '@/store/index'
import type { LayoutApplyHandlers } from './layout-apply-handlers'
import { sendLayoutApply, type WindowLayoutCommand } from './layout-apply-send'

/** `sendLayoutApply` against the current store. */
export function sendLayoutCommandToOwner(
  worktreeId: string,
  command: WindowLayoutCommand,
  handlers: LayoutApplyHandlers
): boolean {
  return sendLayoutApply(useAppStore.getState(), worktreeId, command, handlers)
}
