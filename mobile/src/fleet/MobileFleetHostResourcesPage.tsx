import type { ComponentType } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import type { FleetHost } from '../../../src/shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  FLEET_HOST_RESOURCE_HISTORY_RUNTIME_CAPABILITY,
  fleetHostResourceSample
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-host-resource-history-contract'
import { MobileFleetHostResources } from './MobileFleetHostResources'
import { useMobileFleetHostMemory, type FleetUsageHost } from './use-mobile-fleet-host-memory'
import type { FleetPageFrameProps } from './MobileFleetView'

/** A fleet host's Resources page, opened from its row or sheet on the coordinator's Fleet. */
export function MobileFleetHostResourcesPage(props: {
  Frame: ComponentType<FleetPageFrameProps>
  /** The paired coordinator the page reads through. */
  coordinatorId: string
  client: RpcClient | null
  host: FleetUsageHost
  hosts: readonly FleetHost[]
  onBack: () => void
}) {
  const t = useMobileTranslation()
  const { Frame, host } = props
  const usage = useMobileFleetHostMemory(props.client, host.id)
  const historyRead = useRouteCapability(FLEET_HOST_RESOURCE_HISTORY_RUNTIME_CAPABILITY)
  const listed = props.hosts.find((h) => h.environmentId === host.id)
  const sample = listed?.facts?.resources
    ? fleetHostResourceSample(listed, listed.facts.observedAt)
    : null
  return (
    <Frame
      title={host.name}
      subtitle={t('fleet.resources.title', 'Resources')}
      onBack={props.onBack}
      refreshing={usage.refreshing}
      onRefresh={() => void usage.refresh()}
    >
      <MobileFleetHostResources
        host={{
          name: host.name,
          sample,
          history: { computerId: props.coordinatorId, host: host.id },
          usage: usage.state
        }}
        historyRead={historyRead}
      />
    </Frame>
  )
}
