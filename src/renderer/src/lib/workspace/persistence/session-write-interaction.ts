import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'

/** Quiet window after recent pane/layout gestures before an unsent debounced session save flushes. */
export const SESSION_WRITE_INTERACTION_QUIET_MS = 450

/** Maximum wait from the first dirty session change so continuous gestures cannot starve saves. */
export const SESSION_WRITE_MAX_WAIT_MS = 2_000

let lastInteractionAt: number | null = null

/** Mark recent pane/layout interaction so unsent debounced session saves defer through a brief quiet window. */
export function noteSessionWriteInteraction(now = Date.now()): void {
  lastInteractionAt = now
}

/** Mark interaction when a live layout records frame mutates panes, tabs, or workspace groups. */
export function noteInteractiveLayoutFrame(
  frame: WorkspaceLayoutChangeFrame,
  now = Date.now()
): void {
  if (
    frame.type === 'records' &&
    frame.workspaces.some(
      (entry) =>
        entry.change === 'records' &&
        (entry.paneTrees !== undefined || entry.tabs !== undefined || entry.workspace !== undefined)
    )
  ) {
    lastInteractionAt = now
  }
}

export function getLastSessionWriteInteractionAt(): number | null {
  return lastInteractionAt
}

export function resetSessionWriteInteraction(): void {
  lastInteractionAt = null
}
