import { refreshRuntimeSidebar } from '@/hooks/ipc-events/workspace-catalog/runtime-sidebar-refresh'
import { refreshBotHost } from '@/lib/bot-host-refresh'
import { refreshRuntimeEnvironmentSshTargetMetadata } from '@/runtime/hosts/ssh/runtime-environment-ssh-state'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { refreshRemoteAgentOrchestration } from '@/runtime/agent-orchestration/remote-agent-orchestration'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { readHostActivityMarks } from '@/runtime/activity-marks/activity-mark-host-reads'
import {
  createRuntimeProjectRefreshScheduler,
  type RuntimeProjectRefreshScheduler
} from '@/hooks/ipc-events/workspace-catalog/runtime-project-refresh-scheduler'

/** Re-reads a paired server's projects, coalesced per server, on its project events, its connecting and its stream's replay. */
export function createRuntimeProjectCatalogRefreshScheduler(): RuntimeProjectRefreshScheduler {
  return createRuntimeProjectRefreshScheduler({
    refresh: async (environmentId) => {
      const sidebar = refreshRuntimeSidebar(environmentId, { refreshGroups: true })
      // A shared assistant's host keeps both for its owner and refuses them to a teammate.
      if (!isSharedBotHost(toRuntimeExecutionHostId(environmentId))) {
        // Why: project events can reveal target CRUD, but known target states already arrive by push.
        void refreshRuntimeEnvironmentSshTargetMetadata(environmentId).catch(() => {})
        // Why: hosts without workspaceViewChanged still refresh their columns here.
        void useAppStore.getState().fetchHostWorkspaceStatuses(environmentId)
      }
      // A bot's link to its home changes with this event, as for this app's own catalog; unlisted hosts skip it.
      void refreshBotHost(toRuntimeExecutionHostId(environmentId))
      // Workers that started while this window was away, or the host slept, announced themselves to no one here.
      refreshRemoteAgentOrchestration(environmentId)
      // Marks other devices set while this window was away.
      readHostActivityMarks(environmentId)
      await sidebar
    },
    onError: (error) => {
      console.error('Failed to refresh runtime projects:', error)
    }
  })
}
