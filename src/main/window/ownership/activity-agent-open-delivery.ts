import type { BrowserWindow, WebContents } from 'electron'
import type { ActivityAgentTarget } from '#shared/window-ownership/activity-agent-target'
import { createWindowReadyBuffer } from './window-ready-buffer'

export const ACTIVITY_AGENT_OPENED_CHANNEL = 'activityWindow:agentOpened'
export const ACTIVITY_CONSUME_PENDING_AGENT_OPEN_CHANNEL = 'activityWindow:consumePendingAgentOpen'

const pendingAgentOpens = createWindowReadyBuffer<ActivityAgentTarget>(30_000)

export function deliverActivityAgentOpen(owner: BrowserWindow, target: ActivityAgentTarget): void {
  // Only the newest click opens: one held for another window's reload would open later in it.
  pendingAgentOpens.discardPending()
  pendingAgentOpens.deliver(owner.webContents, target, () =>
    owner.webContents.send(ACTIVITY_AGENT_OPENED_CHANNEL, target)
  )
}

export function consumePendingActivityAgentOpen(sender: WebContents): ActivityAgentTarget | null {
  return pendingAgentOpens.consume(sender)
}

export function resetActivityAgentOpenState(): void {
  pendingAgentOpens.reset()
}
