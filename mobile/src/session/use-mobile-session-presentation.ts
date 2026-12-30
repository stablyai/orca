import type { MobileSessionGroups } from './mobile-session-groups'
import { useEffect } from 'react'
import { useHostConnectionInputs } from '../transport/connection/client-context-connection-metrics'
import { useHostRequestStalled } from '../query/host-request-stall'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useInitialSessionTerminalAutoCreate } from '../terminal/session/creation/use-initial-session-terminal-autocreate'
import { mobileSessionStatusLabel } from '../transport/connection/mobile-session-connection-copy'
import { sessionCommandDockShown } from './mobile-session-command-dock-shown'
import { useDirectionPadAvailable, useShellSideRail } from '../layout/use-shell-side-rail'
import { useCalmConnectionState } from '../transport/connection/calm-connection-state'
import {
  isSessionErrorVerdict,
  sessionConnectionVerdict,
  sessionRetryAvailable,
  sessionStatusDot,
  sessionStatusLine
} from './session-connection-verdict'

function sessionPlaceLabel(name: string, branch: string | null, repo: string | null) {
  if (branch && branch !== name) {
    return branch
  }
  return repo && repo !== name ? repo : branch
}

export function useMobileSessionPresentation(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'connection'
    | 'workspace'
    | 'screenLayout'
    | 'tabState'
    | 'terminalState'
    | 'creation'
    | 'hostDetails'
    | 'selection'
    | 'nativeChat'
    | 'terminalCreate'
    | 'bulkClose'
  >
) {
  const t = useMobileTranslation()
  const { created, hostId, worktreeId, router } = scope.route
  const { hostName, hostEndpoint } = scope.hostDetails
  const { insets } = scope.screenLayout
  const { connState, client, lastConnectedAt, pairedHostState } = scope.connection
  const { terminalsLoaded } = scope.terminalState
  const { activeHandle, activeSessionTabId } = scope.tabState
  const { creating, creatingBrowser, creatingMarkdown, pendingTab, setPendingTab } = scope.creation
  const { initialSessionAutoCreateRef } = scope.selection
  const { handleCreateTerminal } = scope.terminalCreate
  const { visibleTabs } = scope.bulkClose
  // A strip drawn from cache has no active tab until the host's snapshot lands, so the body shows a state, not an empty frame.
  const nothingActive = scope.selection.activeSessionTab === null && !activeHandle
  const showLoadingState = connState === 'connected' && !terminalsLoaded && nothingActive
  // The tab asked for stands in front until the computer's own is both open and listed.
  const pendingTabCovers = pendingTab !== null && pendingTab.fromTabId === activeSessionTabId
  const pendingTabShown =
    pendingTabCovers || (pendingTab && !visibleTabs.some((tab) => tab.id === activeSessionTabId))
      ? pendingTab
      : null
  const pendingTabLanded = pendingTab !== null && pendingTabShown === null
  useEffect(() => {
    if (pendingTabLanded) {
      setPendingTab(null)
    }
  }, [pendingTabLanded, setPendingTab])
  const showEmptyState =
    connState === 'connected' && terminalsLoaded && visibleTabs.length === 0 && !activeHandle

  useInitialSessionTerminalAutoCreate({
    client,
    newlyCreatedWorkspace: created === '1',
    connState,
    terminalsLoaded,
    visibleTabCount: visibleTabs.length,
    activeHandle,
    createInFlight: creating || creatingBrowser || creatingMarkdown,
    stateRef: initialSessionAutoCreateRef,
    worktreeId,
    consumeCreationRoute: () => router.setParams({ created: undefined }),
    createTerminal: () => void handleCreateTerminal()
  })

  // Offer explicit retry after reconnect backoff reaches 90s so recovery need not wait for the next attempt.
  const connectionInputs = useHostConnectionInputs(hostId)
  const connectionVerdict = sessionConnectionVerdict(
    {
      state: connState,
      endpoint: hostEndpoint,
      hostName,
      ...connectionInputs
    },
    t
  )
  // Errors, refused pairings included, keep the title block visible beside side-rail tabs.
  const connectionEscalated = isSessionErrorVerdict(connectionVerdict)

  // Delay reconnect header changes so brief self-healing drops cannot flicker the label.
  const presentedConnState = useCalmConnectionState(connState, lastConnectedAt, hostId)
  const showConnectionRetry = sessionRetryAvailable(
    connectionVerdict,
    pairedHostState === 'connected' ? 'connected' : presentedConnState
  )
  const hostRequestStalled = useHostRequestStalled(client, connState)
  // A session with nothing to draw says it is offline instead of showing an empty frame.
  const showOfflineState = presentedConnState !== 'connected' && nothingActive
  const statusLine = sessionStatusLine({
    verdict: connectionVerdict,
    presentedConnState,
    pendingPath: connectionInputs.pendingPath,
    retryShown: showConnectionRetry,
    t
  })
  const statusDot = sessionStatusDot({ verdict: connectionVerdict, connState, presentedConnState })
  const place = sessionPlaceLabel(
    scope.workspace.worktreeName,
    scope.workspace.worktreeBranch,
    scope.workspace.worktreeRepo
  )
  const terminalSummary =
    statusLine === null
      ? showLoadingState && visibleTabs.length === 0
        ? t('session.presentation.loadingTabs', 'Loading tabs')
        : // The tab count lives in the tab bar, so the header names the branch, or the project when the branch repeats the title.
          (place ?? mobileSessionStatusLabel('connected', t))
      : statusLine.withRetrySuffix
        ? t('session.presentation.tapToRetry', '{{status}} — tap to retry', {
            status: statusLine.label
          })
        : statusLine.label

  const [sideRail, padAvailable] = [useShellSideRail(), useDirectionPadAvailable()]
  const dockBottomInset =
    sessionCommandDockShown(scope) && (sideRail || padAvailable) ? 0 : insets.bottom
  return {
    presentedConnState,
    hostRequestStalled,
    showLoadingState,
    showEmptyState,
    showOfflineState,
    pendingTab: pendingTabShown,
    pendingTabCovers,
    connectionVerdict,
    showConnectionRetry,
    connectionEscalated,
    statusDot,
    place,
    terminalSummary,
    dockBottomInset
  }
}
