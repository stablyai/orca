import { useLocalSearchParams } from 'expo-router'
import { NewWorktreeModalController } from './creation/modal/NewWorktreeModalController'
import {
  hostNewWorktreeSessionRoute,
  startedThreadSessionRoute
} from '../host-new-worktree-session-route'
import { useHostLabelById } from './use-host-label-by-id'
import { useHostWorktreeRows } from './use-host-worktree-rows'
import { useRouteHandoff } from '../navigation/route-handoff'
import { firstParam } from '../navigation/route-param-reader'
import { workspaceRouteHref } from '../navigation/workspace-execution-host'
import { openExternalLink } from '../platform/external-links/external-link'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { useHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'

// Use a transparent drawer page; close returns to its opener and creation replaces it with the new workspace session.
export function NewWorkspacePageScreen() {
  const params = useLocalSearchParams<{ hostId?: string | string[] }>()
  return <NewWorkspaceLauncher hostId={firstParam(params.hostId)} />
}

export function NewWorkspaceLauncher({ hostId }: { hostId: string }) {
  const router = useRouteHandoff()
  const { client, state: connState } = useHostClient(hostId)
  const { hostCapabilities } = useHostProtocolGates()
  const connected = connState === 'connected'
  const worktrees = useHostWorktreeRows(client, connected, hostId)
  const hostLabelById = useHostLabelById(client, connected, hostId)

  return (
    <NewWorktreeModalController
      visible
      client={client}
      hostCapabilities={hostCapabilities}
      hostId={hostId}
      hostLabelById={hostLabelById}
      existingWorktrees={worktrees}
      openExternalUrl={openExternalLink}
      onCreated={(worktreeId, name, warning, executionHost) =>
        router.replace(
          workspaceRouteHref(
            hostNewWorktreeSessionRoute(hostId, worktreeId, name, warning),
            executionHost
          )
        )
      }
      onThreadStarted={(thread, executionHost) =>
        router.replace(workspaceRouteHref(startedThreadSessionRoute(hostId, thread), executionHost))
      }
      onClose={(reason) => {
        // A successful launch replaces this route. Back would pop the page under it too.
        if (reason === 'cancel') {
          router.back()
        }
      }}
    />
  )
}
