// Host ⋯ › Usage and a workspace's Resources: one paired computer as Home's Fleet › Resources shows it.
import { useMemo } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useRouteHandoff } from '../navigation/route-handoff'
import { McpPageFrame } from '../mcp-servers/McpPageFrame'
import { useHostProfile } from '../host-catalog/use-host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { layout } from '../theme/mobile-theme'
import { MobileWorkspaceUsage } from './MobileWorkspaceUsage'
import { useWorkspaceUsage } from './use-workspace-usage'

export function MobileHostUsageScreen() {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const { hostId = '', workspace } = useLocalSearchParams<{ hostId: string; workspace?: string }>()
  const profile = useHostProfile(hostId)
  const hostName = useHostDisplay(profile).title
  const scope = useMemo(() => ({ kind: 'host', hostId }) as const, [hostId])
  const computers = useMemo(() => [{ id: hostId, name: hostName }], [hostId, hostName])
  const usage = useWorkspaceUsage(scope, computers, true)
  return (
    <>
      <McpPageFrame
        title={hostName}
        subtitle={t('fleet.resources.title', 'Resources')}
        onBack={() => router.back()}
        refreshing={usage.refreshing}
        onRefresh={() => void usage.refresh()}
      >
        {/* Every computer has an Accounts page; the page shell cannot tell if its quota reads yet. */}
        <ListGroup style={{ marginBottom: layout.groupInset }}>
          <ListRow
            title={t('fleet.usage.accounts', 'Agent account usage')}
            navigates
            onPress={() => router.push(`/h/${encodeURIComponent(hostId)}/accounts`)}
          />
        </ListGroup>
        <MobileWorkspaceUsage
          scope={scope}
          rows={usage.rows}
          highlightWorktreeId={workspace ?? null}
        />
      </McpPageFrame>
      {usage.readers}
    </>
  )
}
