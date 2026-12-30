import { useMemo } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { NewWorktreeModalController } from './creation/modal/NewWorktreeModalController'
import {
  hostNewWorktreeSessionRoute,
  startedThreadSessionRoute
} from '../host-new-worktree-session-route'
import { useHostLabelById } from './use-host-label-by-id'
import { useHostWorktreeRows } from './use-host-worktree-rows'
import { useHostServerWorktreeRows } from './use-host-server-worktree-rows'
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

export function NewWorkspaceLauncher({
  hostId,
  closesOnSend,
  onClose,
  onOpenSession
}: {
  hostId: string
  closesOnSend?: boolean
  /** In place of going back at once. */
  onClose?: () => void
  /** In place of the session taking this route's place. */
  onOpenSession?: (href: string) => void
}) {
  const router = useRouteHandoff()
  const openSession = onOpenSession ?? ((href: string) => router.replace(href))
  const { client, state: connState } = useHostClient(hostId)
  const { hostCapabilities } = useHostProtocolGates()
  const connected = connState === 'connected'
  const worktrees = useHostWorktreeRows(client, connected, hostId)
  const serverWorktrees = useHostServerWorktreeRows(client, connected, hostId, hostCapabilities)
  const projectActivity = useMemo(
    () => [...worktrees, ...serverWorktrees],
    [serverWorktrees, worktrees]
  )
  const hostLabelById = useHostLabelById(client, connected, hostId)

  return (
    <NewWorktreeModalController
      visible
      closesOnSend={closesOnSend}
      client={client}
      hostCapabilities={hostCapabilities}
      hostId={hostId}
      hostLabelById={hostLabelById}
      existingWorktrees={worktrees}
      projectActivity={projectActivity}
      openExternalUrl={openExternalLink}
      onCreated={(worktreeId, name, warning, executionHost) =>
        openSession(
          workspaceRouteHref(
            hostNewWorktreeSessionRoute(hostId, worktreeId, name, warning),
            executionHost
          )
        )
      }
      onThreadStarted={(thread, executionHost) =>
        openSession(workspaceRouteHref(startedThreadSessionRoute(hostId, thread), executionHost))
      }
      onClose={(reason) => {
        // A successful launch replaces this route. Back would pop the page under it too.
        if (reason === 'cancel') {
          ;(onClose ?? router.back)()
        }
      }}
    />
  )
}
