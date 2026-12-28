import type { TrackedActivity } from './host-live-activity-record'
import type { LiveActivityRuntime } from './live-activity-runtime'
import { sessionTabPaneKey } from '../../../../shared/remote-runtime/session-graph/session-tab-pane-key'
import { liveActivitySessionId } from './agent-overview-content'

export function resolveHostLiveActivitySession(
  entry: TrackedActivity,
  runtime: Pick<LiveActivityRuntime, 'projectLocalAgentSessionTabs'>,
  activityId: string,
  sessionId: string
): { worktreeId: string; paneKey: string } | null {
  for (const frame of entry.frames.values()) {
    for (const tab of runtime.projectLocalAgentSessionTabs(frame).frame.tabs) {
      const paneKey = sessionTabPaneKey(tab)
      if (paneKey && liveActivitySessionId(activityId, frame.worktree, paneKey) === sessionId) {
        return { worktreeId: frame.worktree, paneKey }
      }
    }
  }
  return null
}
