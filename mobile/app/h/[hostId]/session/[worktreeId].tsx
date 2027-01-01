import { workspaceRouteParams } from '../../../../src/navigation/workspace-execution-host'
import { useCallback } from 'react'
import { useLocalSearchParams, useRouter } from 'expo-router'
import {
  firstParam,
  readWorkspaceRouteExecutionHost
} from '../../../../src/navigation/route-param-reader'
import { ITEM_ONLY_PARAM } from '../../../../src/navigation/host-stack-navigation'
import {
  CREATED_HOST_WARNING_PARAM,
  CREATED_SETUP_UPDATE_PARAM
} from '../../../../src/host-new-worktree-session-route'
import {
  SESSION_REQUEST_PARAMS,
  sessionScreenIdentity,
  STANDALONE_SESSION_PARAM
} from '../../../../src/session/session-pane-intent'
import { mobileSessionPathname } from '../../../../src/session/mobile-session-route'
import {
  shellScreenRoute,
  shellScreenRouteKey
} from '../../../../src/mobile-web-shell/routing/shell-screen-route'
import { withRenewal } from '../../../../src/account/screens/with-renewal'
import { MobileWebShellScreen } from '../../../../src/mobile-web-shell/MobileWebShellScreen'
import type { BridgeClearableRouteParam } from '../../../../src/mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { PageRouteUnavailableScreen } from '../../../../src/mobile-web-shell/presentation/PageRouteUnavailableScreen'

// paneKey selects a tab within the current session, not a new identity; remounting on it reloads the page and loses repeated taps.
// Deliver it as a route update via repeated init only to supporting pages, then clear the native param so later init cannot replay it.
// The desktop serves the bundle. The web session scopes workspace calls to the execution host.
function MobileSessionScreen() {
  // Use firstParam for every query key; encoding String(array) could create a valid segment naming a nonexistent workspace.
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    executionHost?: string | string[]
    expectedBotRuntimeId?: string | string[]
    expectedBotSourceId?: string | string[]
    worktreeId?: string | string[]
    name?: string | string[]
    created?: string | string[]
    warning?: string | string[]
    setup?: string | string[]
    hostWarning?: string | string[]
    homeDraft?: string | string[]
    paneKey?: string | string[]
    botItem?: string | string[]
    openIntent?: string | string[]
    paneIntent?: string | string[]
    itemOnly?: string | string[]
    newTerminal?: string | string[]
  }>()
  const hostId = firstParam(params.hostId)
  const worktreeId = firstParam(params.worktreeId)
  const executionHost = readWorkspaceRouteExecutionHost(params.executionHost)
  const router = useRouter()
  const paneKey = firstParam(params.paneKey) ?? ''
  const paneIntent = firstParam(params.paneIntent)
  const botItem = firstParam(params.botItem) ?? ''
  const homeDraft = firstParam(params.homeDraft) ?? ''
  const expectedBotRuntimeId = firstParam(params.expectedBotRuntimeId)
  const openIntent = firstParam(params.openIntent) ?? ''
  const newTerminal = firstParam(params.newTerminal) ?? ''
  // Clear only the consumed request; a newer tap must survive.
  const eraseRequest = useCallback(
    (param: BridgeClearableRouteParam, value: string) => {
      const held: Partial<Record<BridgeClearableRouteParam, string>> = {
        paneKey,
        paneIntent,
        botItem,
        homeDraft,
        expectedBotRuntimeId,
        openIntent,
        newTerminal
      }
      if (value === '' || value !== held[param]) {
        return
      }
      if (param === 'paneIntent') {
        if (expectedBotRuntimeId) {
          router.setParams({
            expectedBotRuntimeId: '',
            expectedBotSourceId: '',
            paneKey: '',
            paneIntent: ''
          })
        }
        return
      }
      if (
        expectedBotRuntimeId &&
        paneIntent &&
        (param === 'expectedBotRuntimeId' || param === 'paneKey')
      ) {
        return
      }
      router.setParams(
        param === 'expectedBotRuntimeId'
          ? { expectedBotRuntimeId: '', expectedBotSourceId: '' }
          : { [param]: '' }
      )
    },
    [botItem, expectedBotRuntimeId, homeDraft, newTerminal, openIntent, paneIntent, paneKey, router]
  )

  // Omit empty params: created=1 is one-shot, warning is host text, absent name derives a label, and empty paneKey marks a spent tap.
  const routeParams: Record<string, string> = {
    ...Object.fromEntries(
      (
        [
          'name',
          'created',
          'warning',
          CREATED_SETUP_UPDATE_PARAM,
          CREATED_HOST_WARNING_PARAM,
          ...SESSION_REQUEST_PARAMS,
          ITEM_ONLY_PARAM
        ] as const
      )
        .map((key) => [key, firstParam(params[key])] as const)
        .filter(([, value]) => value !== '')
    ),
    ...workspaceRouteParams(executionHost),
    // This entry's page starts on the session, so its Back must pop this entry, not open the host list.
    [STANDALONE_SESSION_PARAM]: '1'
  }
  const route =
    hostId && worktreeId
      ? shellScreenRoute({
          pathname: mobileSessionPathname(hostId, worktreeId),
          params: routeParams
        })
      : null

  if (route === null) {
    return <PageRouteUnavailableScreen hostId={hostId} />
  }
  // Item and pane requests update the current page without discarding its bridge.
  // Keep shared shellScreenRouteKey unchanged because other screens treat param changes as identity changes.
  return (
    <MobileWebShellScreen
      key={shellScreenRouteKey({
        pathname: route.pathname,
        params: sessionScreenIdentity(routeParams)
      })}
      hostId={hostId}
      route={route}
      onRouteParamClear={eraseRequest}
    />
  )
}

export default withRenewal(MobileSessionScreen)
