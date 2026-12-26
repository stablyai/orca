import { AppState } from 'react-native'
import { chatPaneKeySessionId } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { toRuntimeExecutionHostId } from '../../../../src/shared/execution-host/execution-host'

type ViewedWorkspace =
  | { worktreeId: string; executionHost?: string }
  | { sharedSessionId: string; executionHost: string }

// `executionHost` is the route's server; absent for the desktop's own workspaces.
// A host document shows sessions inside itself, so on its route the session comes from what its page reports.
type Viewing = ({ hostId: string } & (ViewedWorkspace | { hostDocument: true })) | null
let viewing: Viewing = null
const hostDocumentSessions = new Map<string, ViewedWorkspace>()

export function setNotificationViewingWorkspace(value: Viewing): void {
  viewing = value
}

// A session route names its workspace; the host list's document can show one inside itself.
export function notificationViewingOfRoute(
  pathname: string,
  params: {
    hostId?: string
    worktreeId?: string
    executionHost?: string
    expectedPeerFingerprint?: string | string[]
    environmentId?: string
    sessionId?: string
  }
): Viewing {
  const { hostId, worktreeId, executionHost, environmentId, sessionId } = params
  if (typeof hostId !== 'string') {
    return null
  }
  if (
    pathname.includes('/shared/') &&
    typeof environmentId === 'string' &&
    typeof sessionId === 'string'
  ) {
    return {
      hostId,
      sharedSessionId: sessionId,
      executionHost: toRuntimeExecutionHostId(environmentId)
    }
  }
  if (pathname.includes('/session/') && typeof worktreeId === 'string') {
    // Alerts identify the relay alias, which may now point to a different peer.
    const peer = params.expectedPeerFingerprint
    if (Array.isArray(peer) ? peer.some(Boolean) : peer) {
      return null
    }
    return { hostId, worktreeId, ...(typeof executionHost === 'string' ? { executionHost } : {}) }
  }
  return /^\/h\/[^/]+$/.test(pathname) ? { hostId, hostDocument: true } : null
}

export function setHostDocumentSession(hostId: string, session: ViewedWorkspace | null): void {
  if (session === null) {
    hostDocumentSessions.delete(hostId)
  } else {
    hostDocumentSessions.set(hostId, session)
  }
}

// The session a page location names, or null for any other screen.
export function sessionOfPageLocation(href: string): ViewedWorkspace | null {
  const match = /^\/h\/[^/?]+\/session\/([^/?]+)(?:\?(.*))?$/.exec(href)
  if (match === null) {
    return null
  }
  try {
    const query = new URLSearchParams(match[2] ?? '')
    if (query.getAll('expectedPeerFingerprint').some(Boolean)) {
      return null
    }
    const executionHost = query.get('executionHost')
    return {
      worktreeId: decodeURIComponent(match[1]!),
      ...(executionHost ? { executionHost } : {})
    }
  } catch {
    return null
  }
}

/** The workspace on screen, or null for any other screen. */
export function workspaceOnScreen(
  pathname: string,
  params: Parameters<typeof notificationViewingOfRoute>[1] & { open?: string }
): ({ hostId: string } & ViewedWorkspace) | null {
  const route = notificationViewingOfRoute(pathname, params)
  if (route === null || !('hostDocument' in route)) {
    return route
  }
  // One its page hasn't taken yet is where that screen is going.
  const opening = params.open ? sessionOfPageLocation(params.open) : null
  const shown = opening ?? hostDocumentSessions.get(route.hostId)
  return shown ? { hostId: route.hostId, ...shown } : null
}

export function shouldSuppressNotificationWhileViewing(
  event: { worktreeId?: string; paneKey?: string; executionHost?: string },
  hostId: string,
  suppressWhileViewing: boolean
): boolean {
  if (!suppressWhileViewing || AppState.currentState !== 'active' || viewing?.hostId !== hostId) {
    return false
  }
  const shown = 'hostDocument' in viewing ? hostDocumentSessions.get(hostId) : viewing
  if (shown === undefined) {
    return false
  }
  if ('sharedSessionId' in shown) {
    return (
      shown.executionHost === event.executionHost &&
      typeof event.paneKey === 'string' &&
      chatPaneKeySessionId(event.paneKey) === shown.sharedSessionId
    )
  }
  return shown.worktreeId === event.worktreeId && shown.executionHost === event.executionHost
}
