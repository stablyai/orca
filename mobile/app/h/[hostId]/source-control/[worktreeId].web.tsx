import { withWorkspaceRoute } from '../../../../src/navigation/workspace-route'
import { useLocalSearchParams } from 'expo-router'
import { MobileSourceControlRoutePanel } from '../../../../src/source-control/MobileSourceControlRoutePanel'
import { firstParam } from '../../../../src/navigation/route-param-reader'
import { parseSourceControlHubTab } from '../../../../src/source-control/panel/mobile-source-control-hub-tab'
import { useRouteOpenIntent } from '../../../../src/navigation/use-route-open-intent'
import { gitStatusOpenKey } from '../../../../src/source-control/changes/mobile-git-status-query'
import { gitHistoryOpenKey } from '../../../../src/source-control/history/mobile-git-history'

// Render screen directly: native sibling imports a shell module that throws in browsers, and manifest imports every route.
export default withWorkspaceRoute(function MobileSourceControlScreen() {
  // Match native firstParam handling even though init.route.params currently guarantees strings.
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    worktreeId?: string | string[]
    name?: string | string[]
    tab?: string | string[]
  }>()
  const hostId = firstParam(params.hostId)
  const worktreeId = firstParam(params.worktreeId)
  const initialTab = parseSourceControlHubTab(firstParam(params.tab))
  useRouteOpenIntent([
    gitStatusOpenKey(worktreeId),
    ...(initialTab === 'history' ? [gitHistoryOpenKey(worktreeId)] : [])
  ])
  return (
    <MobileSourceControlRoutePanel
      hostId={hostId}
      worktreeId={worktreeId}
      name={firstParam(params.name)}
      initialTab={initialTab}
      embedded={false}
    />
  )
})
