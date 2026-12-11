import { app } from 'electron'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { agentSessionRecordStoreHostServing } from '../../runtime/agent-session/records/agent-session-record-store-serving'
import { isHostShuttingDown } from '../quit/host-shutdown-state'
import { mainProcessState as state } from '../main-process-state'
import { provideManagedAgentDetection } from '../../runtime/rpc/methods/host-management/managed-copy-detection'
import {
  admitOrcadProviderRelaySpawn,
  bindOrcadStopTerminalAdmission
} from '../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { installHostDaemonProviderRelayRoute } from '../../provider-relay/host-daemon-provider-relay-route'

// Background chat-journal maintenance waits for this Electron host's serving milestone.
const serving = Promise.withResolvers<void>()
// Desktop's automatic journal work also waits for the first-window fence; serve has none.
let windowFence: Promise<unknown> = Promise.resolve()

/** Serve boots the saved-chat writer now; desktop waits for the first-window fence, so window creation keeps the disk. */
export function beginChatJournalStartup(
  runtime: Pick<
    OrcaRuntimeService,
    'beginStructuredAgentSessionStartupOpen' | 'terminalUpdateAdmission'
  >,
  serveMode: boolean
): void {
  // Detection counts Orca's copies from launch, before the release reclaim in chatJournalHostServing.
  provideManagedAgentDetection()
  if (serveMode) {
    bindOrcadStopTerminalAdmission(runtime.terminalUpdateAdmission)
    // Before the journal opens: kept chats are judged against the daemon from their first read.
    installHostDaemonProviderRelayRoute({
      daemonReady: () => state.localPtyProviderStartupReady,
      appVersion: app.getVersion(),
      settings: () => state.store?.getSettings(),
      bots: () => state.store?.getBots() ?? null,
      admitSpawn: admitOrcadProviderRelaySpawn
    })
    runtime.beginStructuredAgentSessionStartupOpen(serving.promise)
    return
  }
  windowFence = state.firstWindowStartupServicesReady
  void windowFence.then(
    () => {
      // A fence that settles after quit or failed startup committed must not open past teardown.
      if (!isHostShuttingDown()) {
        runtime.beginStructuredAgentSessionStartupOpen(serving.promise)
      }
    },
    () => {}
  )
}

/** Serving milestone: maintenance, CI-line watches and runtime release reclaim start after the bounded first-window fence, never the renderer. */
export function chatJournalHostServing(): void {
  serving.resolve()
  void windowFence
    .catch(() => {})
    .then(async () => {
      const runtime = state.core.runtime
      if (!runtime || isHostShuttingDown()) {
        return
      }
      agentSessionRecordStoreHostServing(runtime)
      // Skip loading managed-runtime installers when this profile has never installed one.
      const hasManagedRuntimes = await access(join(getProfileUserDataPath(), 'agent-runtimes'))
        .then(() => true)
        .catch(() => false)
      if (!hasManagedRuntimes || isHostShuttingDown()) {
        return
      }
      const { reclaimManagedRuntimeReleasesAtLaunch, startManagedRuntimeAutoUpdates } =
        await import('../../runtime/rpc/methods/host-management/managed-runtime-install')
      if (isHostShuttingDown()) {
        return
      }
      reclaimManagedRuntimeReleasesAtLaunch(runtime)
      startManagedRuntimeAutoUpdates()
    })
}
