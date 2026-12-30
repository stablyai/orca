import { withWorkspaceRoute } from '../../../../src/navigation/workspace-route'
import {
  useWorkspaceExecutionHost,
  workspaceRouteParams
} from '../../../../src/navigation/workspace-execution-host'
import { useLocalSearchParams } from 'expo-router'
import { firstParam } from '../../../../src/navigation/route-param-reader'
import {
  shellScreenRoute,
  shellScreenRouteKey
} from '../../../../src/mobile-web-shell/routing/shell-screen-route'
import { MobileWebShellScreen } from '../../../../src/mobile-web-shell/MobileWebShellScreen'
import { PageRouteUnavailableScreen } from '../../../../src/mobile-web-shell/presentation/PageRouteUnavailableScreen'
import { useNativeOpenIntentForwarding } from '../../../../src/navigation/use-native-open-intent-forwarding'

// Gate route and grants before mounting shell; legacy pr/history redirects remain native so the page session cannot retain a replaced pathname.
export default withWorkspaceRoute(function MobileSourceControlScreen() {
  // Use firstParam for every query key; encoding String(array) could create a valid segment naming a nonexistent workspace.
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    worktreeId?: string | string[]
    name?: string | string[]
    origin?: string | string[]
    tab?: string | string[]
  }>()
  const hostId = firstParam(params.hostId)
  const worktreeId = firstParam(params.worktreeId)
  const name = firstParam(params.name)
  const origin = firstParam(params.origin)
  const tab = firstParam(params.tab)

  // Omit absent name/origin/tab and empty param record: screen defaults differ from explicitly empty labels/lenses.
  const executionHost = useWorkspaceExecutionHost()
  const { openIntentParams, onRouteParamClear } = useNativeOpenIntentForwarding()
  const routeParams = {
    ...(name === '' ? {} : { name }),
    ...(origin === '' ? {} : { origin }),
    ...(tab === '' ? {} : { tab }),
    ...workspaceRouteParams(executionHost)
  }
  const identity =
    hostId && worktreeId
      ? shellScreenRoute({
          pathname: `/h/${encodeURIComponent(hostId)}/source-control/${encodeURIComponent(worktreeId)}`,
          ...(Object.keys(routeParams).length === 0 ? {} : { params: routeParams })
        })
      : null

  const route =
    identity && Object.keys(openIntentParams).length > 0
      ? { ...identity, params: { ...identity.params, ...openIntentParams } }
      : identity

  if (route === null || identity === null) {
    return <PageRouteUnavailableScreen hostId={hostId} />
  }
  // Key by route to dispose the old grant-bearing bridge; prop changes would retain the previous route’s grants.
  // The tap's openIntent stays out of the key: the page clearing it must not remount the shell.
  return (
    <MobileWebShellScreen
      key={shellScreenRouteKey(identity)}
      hostId={hostId}
      route={route}
      onRouteParamClear={onRouteParamClear}
    />
  )
})
