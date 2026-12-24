import { useRelayRecoveryStatus } from '../transport/connection/client-context-connection-metrics'
import { useHostRequestStalled } from '../query/host-request-stall'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useInitialSessionTerminalAutoCreate } from '../terminal/session/creation/use-initial-session-terminal-autocreate'
import { mobileSessionStatusLabel } from '../transport/connection/mobile-session-connection-copy'
import type { MobileSessionBulkCloseModel } from './tabs/use-mobile-session-bulk-close'
import {
  sessionCommandDockShown,
  type SessionCommandDockVisibilityState
} from './mobile-session-command-dock-shown'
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

type MobileSessionPresentationScope = Pick<
  MobileSessionBulkCloseModel,
  | 'created'
  | 'hostId'
  | 'hostName'
  | 'worktreeId'
  | 'router'
  | 'insets'
  | 'connState'
  | 'client'
  | 'reconnectAttempts'
  | 'lastConnectedAt'
  | 'terminalsLoaded'
  | 'activeHandle'
  | 'creating'
  | 'creatingBrowser'
  | 'creatingMarkdown'
  | 'hostEndpoint'
  | 'initialSessionAutoCreateRef'
  | 'handleCreateTerminal'
  | 'visibleTabs'
  | 'forceReconnectHost'
  | 'activeSessionTab'
  | 'worktreeName'
  | 'worktreeBranch'
  | 'worktreeRepo'
> &
  SessionCommandDockVisibilityState

export function useMobileSessionPresentation(scope: MobileSessionPresentationScope) {
  const t = useMobileTranslation()
  const {
    created,
    hostId,
    hostName,
    worktreeId,
    router,
    insets,
    connState,
    client,
    reconnectAttempts,
    lastConnectedAt,
    terminalsLoaded,
    activeHandle,
    creating,
    creatingBrowser,
    creatingMarkdown,
    hostEndpoint,
    initialSessionAutoCreateRef,
    handleCreateTerminal,
    visibleTabs,
    forceReconnectHost
  } = scope
  // A strip drawn from cache has no active tab until the host's snapshot lands, so the body shows a state, not an empty frame.
  const nothingActive = scope.activeSessionTab === null && !activeHandle
  const showLoadingState = connState === 'connected' && !terminalsLoaded && nothingActive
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
  const relayRecovery = useRelayRecoveryStatus(hostId)
  const connectionVerdict = sessionConnectionVerdict(
    {
      state: connState,
      reconnectAttempts,
      lastConnectedAt,
      endpoint: hostEndpoint,
      hostName,
      ...relayRecovery
    },
    t
  )
  // Errors, refused pairings included, keep the title block visible beside side-rail tabs.
  const connectionEscalated = isSessionErrorVerdict(connectionVerdict)
  const showConnectionRetry = sessionRetryAvailable(connectionVerdict, forceReconnectHost !== null)

  // Delay reconnect header changes so brief self-healing drops cannot flicker the label.
  const presentedConnState = useCalmConnectionState(connState, lastConnectedAt)
  const hostRequestStalled = useHostRequestStalled(client, connState)
  // A session with nothing to draw says it is offline instead of showing an empty frame.
  const showOfflineState = presentedConnState !== 'connected' && nothingActive
  const statusLine = sessionStatusLine({
    verdict: connectionVerdict,
    presentedConnState,
    pendingPath: relayRecovery.pendingPath,
    retryShown: showConnectionRetry,
    t
  })
  const statusDot = sessionStatusDot({ verdict: connectionVerdict, connState, presentedConnState })
  const terminalSummary =
    statusLine === null
      ? showLoadingState && visibleTabs.length === 0
        ? t('session.presentation.loadingTabs', 'Loading tabs')
        : // The tab count lives in the tab bar, so the header names the branch, or the project when the branch repeats the title.
          (sessionPlaceLabel(scope.worktreeName, scope.worktreeBranch, scope.worktreeRepo) ??
          mobileSessionStatusLabel('connected', t))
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
    connectionVerdict,
    connectionStatusLabel: statusLine?.label ?? null,
    showConnectionRetry,
    connectionEscalated,
    statusDot,
    terminalSummary,
    dockBottomInset
  }
}

export type MobileSessionPresentationModel = MobileSessionBulkCloseModel &
  ReturnType<typeof useMobileSessionPresentation>
