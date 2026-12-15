import { showStartupLayoutFrames } from '../../runtime/workspace-layout/frames/workspace-layout-frame-sync'
import { showServerLayoutFrames } from '../../runtime/workspace-layout/server/server-layout-frames'
import { followSleepingRecordsInLayoutOwner } from '../../runtime/workspace-layout/sleep-records/sleeping-records-to-layout-owner'

/** Start main/server layout frame streams and sleeping-record syncing after boot hydration. */
export function startHydratedWorkspaceLayoutStreams(): void {
  // After initial frames, each main/server stream owns its workspaces’ layout. Restore retains view and frame-absent records: sleeping agents, closed tabs, default-tab marks and reconnect plans; main tracks later resume changes.
  showStartupLayoutFrames()
  showServerLayoutFrames()
  followSleepingRecordsInLayoutOwner()
}
