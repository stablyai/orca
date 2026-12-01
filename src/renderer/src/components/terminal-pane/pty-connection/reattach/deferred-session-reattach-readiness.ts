import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import {
  awaitAgentStatusStartupSnapshot,
  isAgentStatusStartupSnapshotReady
} from '@/hooks/ipc-events/agent-status/agent-status-startup-snapshot'

export async function whenRestoredSessionCanReattach(
  session: ConnectPanePtySession,
  reattach: () => void
): Promise<void> {
  const generation = session.transportStreamGeneration
  let waitedForSnapshot = false
  if (
    !session.runtimeEnvironmentId &&
    !session.buildColdRestoreAgentResumeStartup() &&
    !isAgentStatusStartupSnapshotReady()
  ) {
    waitedForSnapshot = true
    await awaitAgentStatusStartupSnapshot()
  }
  if (
    session.disposed ||
    generation !== session.transportStreamGeneration ||
    (waitedForSnapshot &&
      session.deps.paneTransportsRef.current.get(session.pane.id) !== session.transport)
  ) {
    return
  }
  reattach()
}
