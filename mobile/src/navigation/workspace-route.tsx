import { useContext, useMemo, type ReactNode } from 'react'
import { useLocalSearchParams } from 'expo-router'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  firstParam,
  readWorkspaceRouteExecutionHost,
  workspaceExecutionHostsMatch
} from './route-param-reader'
import { WorkspacePeerContext } from './workspace-peer-route'
import { WorkspaceExecutionHostContext } from './workspace-execution-host'
import { MobileAgentHostContext, mobileAgentHostKey } from '../agents/mobile-agent-host-context'
import {
  HostStatusGatesContext,
  useOptionalHostProtocolGates
} from '../components/host-connection/host-protocol-gates-context'
import { PageRouteUnavailableScreen } from '../mobile-web-shell/presentation/PageRouteUnavailableScreen'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { WorkspaceServerContext } from '../worktree/execution-hosts/workspace-server-context'
import { useWorkspaceServer } from '../worktree/execution-hosts/workspace-server'

const NO_CAPABILITIES: readonly string[] = []

// Route calls, pushes and feature gates through executionHost; absent means the paired desktop. Unreachable servers get an explicit refusal after desktop status settles.
export function WorkspaceRoute({ children }: { children: ReactNode }) {
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    executionHost?: string | string[]
    expectedPeerFingerprint?: string | string[]
  }>()
  return (
    <WorkspaceExecutionScope
      hostId={firstParam(params.hostId)}
      executionHost={readWorkspaceRouteExecutionHost(params.executionHost)}
      expectedPeerFingerprint={firstParam(params.expectedPeerFingerprint) || undefined}
    >
      {children}
    </WorkspaceExecutionScope>
  )
}

/** A route's execution scope for one workspace; screens that show another workspace in place nest their own. */
export function WorkspaceExecutionScope({
  hostId,
  executionHost,
  expectedPeerFingerprint: requestedPeer,
  children
}: {
  hostId: string
  executionHost: ExecutionHostId | undefined
  expectedPeerFingerprint?: string
  children: ReactNode
}) {
  const inherited = useContext(WorkspacePeerContext)
  const expectedPeerFingerprint =
    requestedPeer ??
    (inherited?.hostId === hostId &&
    workspaceExecutionHostsMatch(inherited.executionHost, executionHost)
      ? inherited.expectedPeerFingerprint
      : undefined)
  const { client, state } = useHostClient(hostId)
  const outerServer = useContext(WorkspaceServerContext)
  const contextGates = useOptionalHostProtocolGates()
  // Nested in a server's scope, the gates in context are that server's, not the desktop's.
  const desktopGates = outerServer ? (outerServer.desktopGates ?? null) : contextGates
  const { routeHost, server } = useWorkspaceServer({
    client,
    connState: state,
    desktopCapabilities: desktopGates?.hostCapabilities ?? NO_CAPABILITIES,
    desktopGates,
    executionHost,
    expectedPeerFingerprint
  })
  const peer = useMemo(
    () => ({ hostId, executionHost, expectedPeerFingerprint }),
    [hostId, executionHost, expectedPeerFingerprint]
  )
  // A known connection can precede this scope's client acquisition by one render.
  if (
    client &&
    state === 'connected' &&
    desktopGates &&
    !desktopGates.statusPending &&
    routeHost === null
  ) {
    return <PageRouteUnavailableScreen hostId={hostId} reason="unreachable-server" />
  }
  const agentHost = mobileAgentHostKey(hostId, executionHost)
  const screens = (
    <MobileAgentHostContext.Provider value={agentHost}>
      <WorkspaceExecutionHostContext.Provider value={executionHost}>
        <WorkspacePeerContext.Provider value={peer}>{children}</WorkspacePeerContext.Provider>
      </WorkspaceExecutionHostContext.Provider>
    </MobileAgentHostContext.Provider>
  )
  if (server) {
    return (
      <WorkspaceServerContext.Provider value={server}>
        <HostStatusGatesContext.Provider value={server.gates}>
          {screens}
        </HostStatusGatesContext.Provider>
      </WorkspaceServerContext.Provider>
    )
  }
  // A desktop workspace shown inside a server's scope goes back to desktop routing and gates.
  return outerServer ? (
    <WorkspaceServerContext.Provider value={undefined}>
      <HostStatusGatesContext.Provider value={desktopGates}>
        {screens}
      </HostStatusGatesContext.Provider>
    </WorkspaceServerContext.Provider>
  ) : (
    screens
  )
}

export function withWorkspaceRoute(Screen: () => ReactNode): () => ReactNode {
  return function WorkspaceRouteScreen() {
    return (
      <WorkspaceRoute>
        <Screen />
      </WorkspaceRoute>
    )
  }
}
