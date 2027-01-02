import { useEffect, useState } from 'react'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { bottomSearchBarHeight } from '../../../src/components/nav-bar/BottomSearchBar'
import { newWorkspaceOverlayHref } from '../../../src/new-workspace/new-workspace-overlay-route'
import { sessionOfPageLocation } from '../../../src/notifications/delivery-policy/notification-viewing-policy'
import {
  dismissOpenedWorkspace,
  useSentWorkspaces
} from '../../../src/new-workspace/sent/sent-workspaces'
import { SentWorkspaceTray } from '../../../src/new-workspace/sent/SentWorkspaceTray'
import { useOpenSessionHref } from '../../../src/new-workspace/sent/use-open-session-href'
import { firstParam } from '../../../src/navigation/route-param-reader'
import { MobileWebShellScreen } from '../../../src/mobile-web-shell/MobileWebShellScreen'
import { shellScreenRoute } from '../../../src/mobile-web-shell/routing/shell-screen-route'
import { PageRouteUnavailableScreen } from '../../../src/mobile-web-shell/presentation/PageRouteUnavailableScreen'
import { useBotLinkNotice } from '../../../src/bots/links/use-bot-link-notice'
import { HostListClear } from '../../../src/mobile-web-shell/host-gates/host-area-serving'
import { useHostDocumentOpenTarget } from '../../../src/mobile-web-shell/routing/use-host-document-open-target'
import { useHostOrcaRestartingTo } from '../../../src/host-screen/identity/updates/use-host-orca-update'
import { withRenewal } from '../../../src/account/screens/with-renewal'
import { useMobileTranslation } from '../../../src/i18n/use-mobile-translation'

// Encode decoded hostId so ?, # and whitespace cannot form a pathname the page refuses; shell gates unsupported bundles.
function HostListScreen() {
  // Use firstParam: encoding String(array) creates a valid segment naming a nonexistent host; an empty array is truthy and otherwise builds /h/.
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    linkNotice?: string | string[]
  }>()
  const hostId = firstParam(params.hostId)
  const t = useMobileTranslation()
  const linkNotice = useBotLinkNotice(hostId, firstParam(params.linkNotice))
  // A restart the phone asked for must not read as a failure while the computer reconnects.
  const restartingTo = useHostOrcaRestartingTo(hostId)
  const notice = restartingTo
    ? t('host.updates.updatingTo', 'Updating to {{version}}…', { version: restartingTo })
    : linkNotice
  const { routeParams, onRouteParamClear, onPageLocation } = useHostDocumentOpenTarget(hostId)
  // Pages too old to say where they are never count as on their list.
  const [location, setLocation] = useState('')
  const sent = useSentWorkspaces()
  useEffect(() => {
    const session = location.startsWith(`/h/${encodeURIComponent(hostId)}/session/`)
      ? sessionOfPageLocation(location)
      : null
    if (session && 'worktreeId' in session) {
      dismissOpenedWorkspace(hostId, session.worktreeId, session.executionHost ?? '')
    }
  }, [hostId, location, sent])

  // Validate through bridge schema: encoding cannot make dot/dot-dot host ids valid.
  const route =
    hostId === ''
      ? null
      : shellScreenRoute({
          pathname: `/h/${encodeURIComponent(hostId)}`,
          ...(routeParams === undefined ? {} : { params: routeParams })
        })
  if (route === null) {
    return <PageRouteUnavailableScreen hostId={hostId} />
  }
  return (
    <MobileWebShellScreen
      // Remount on host change to discard the old session’s grants; `open` updates the document in place.
      key={hostId}
      hostId={hostId}
      route={route}
      notice={notice}
      onRouteParamClear={onRouteParamClear}
      onPageLocation={(href) => {
        setLocation(href)
        onPageLocation(href)
      }}
      floating={
        <>
          {location === route.pathname && <HostListSentTray />}
          {(location === '' || location === route.pathname) && <HostListClear />}
        </>
      }
    />
  )
}

function HostListSentTray() {
  const router = useRouter()
  const openSession = useOpenSessionHref()
  const insets = useSafeAreaInsets()
  return (
    <SentWorkspaceTray
      sent={useSentWorkspaces()}
      bottomInset={bottomSearchBarHeight(insets.bottom)}
      overSearchBar
      onOpen={openSession}
      onEdit={(hostId) => router.push(newWorkspaceOverlayHref([hostId], { overHost: true }))}
    />
  )
}

// Wide: the session owns the whole host area when the page declares `canOwnHostArea`.
export default withRenewal(HostListScreen)
