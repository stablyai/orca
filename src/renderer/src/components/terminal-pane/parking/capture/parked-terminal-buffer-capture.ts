import {
  shouldPreserveTerminalScrollbackBuffers,
  type RepoConnection
} from '../../../../../../shared/workspace-session/workspace-session-terminal-buffers'
import { captureTerminalShutdownBuffersBestEffort } from '@/store/terminals/sleep/shutdown-buffer-captures'

type ParkedTerminalCaptureArgs = {
  worktreeId: string
  tabIds: readonly string[]
  repos: readonly RepoConnection[]
}

/** Capture every remote force-park, shared for another desktop's cold restore; ordinary parks use OrdinaryParkCaptureEpisodes. Build capability does not prove retained host bytes, and unavailable snapshots are unverifiable, not empty. False coverage leaves the episode unmarked for retry (docs/agents-md-refs/ssh-execution-boundary.md). */
export function captureParkedTerminalBuffers({
  worktreeId,
  tabIds,
  repos
}: ParkedTerminalCaptureArgs): boolean {
  // Local capture is disabled here; replacing its layout would only erase stored buffers such as exited setup output.
  if (!shouldPreserveTerminalScrollbackBuffers(worktreeId, repos)) {
    return true
  }
  const { requested, captured } = captureTerminalShutdownBuffersBestEffort(tabIds, {
    includeLocalBuffers: false
  })
  return captured === requested
}
