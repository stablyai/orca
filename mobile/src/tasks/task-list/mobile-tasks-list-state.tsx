import { Inbox } from 'lucide-react-native'
import {
  HostOfflineBanner,
  useHostOfflineBanner
} from '../../components/host-connection/HostOfflineBanner'
import {
  MobileLoadErrorState,
  MobileNoMatchState,
  MobileOfflineState
} from '../../components/feedback/MobileStateView'
import { View } from '../../ui/primitives'
import { EmptyState } from '../../ui/components/EmptyState'
import { Spinner } from '../../ui/components/Progress'
import { useForceReconnect } from '../../transport/connection/host-client-hooks'
import { isConnectionOutage } from '../../transport/connection/connection-health'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useHostProfile } from '../../host-catalog/use-host-profile'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { clearMobileTasksSearch } from '../screen/mobile-tasks-search-control'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'

export function ignoreKeptRowPress(): void {}

/** True when the list body itself shows the load failure, so the banner above must not repeat it. */
export function mobileTasksListShowsError(model: ConnectionPresentationModel): boolean {
  if (!model.error) {
    return false
  }
  if (!model.tasksSupported) {
    return true
  }
  if (model.loading) {
    return false
  }
  if (model.provider === 'github' && model.githubMode === 'project') {
    return false
  }
  if (model.provider === 'linear') {
    return model.linearConnected && model.linearIssuesForView.length === 0
  }
  if (model.provider === 'jira') {
    return model.jiraConnection.connected && model.sortedItems.length === 0
  }
  return model.sortedItems.length === 0
}

/** The task list's loading, failed, no-match and empty bodies; null once there are rows to draw. */
export function renderMobileTasksListState(
  model: ConnectionPresentationModel,
  itemCount: number,
  bottomBarHeight: number
) {
  const { t } = model
  if (model.loading) {
    return (
      <MobileTasksLoadingState
        label={t('tasks.listState.loading', 'Loading tasks…')}
        bottomInset={bottomBarHeight}
      />
    )
  }
  if (itemCount > 0) {
    return null
  }
  // A failed read must not pass for an empty list.
  if (model.error) {
    return (
      <MobileLoadErrorState
        error={model.error}
        onRetry={() => void model.refreshTasks()}
        bottomInset={bottomBarHeight}
      />
    )
  }
  if (model.hasSearch) {
    return (
      <MobileNoMatchState
        message={model.emptyLabel}
        onClear={() => clearMobileTasksSearch(model)}
        bottomInset={bottomBarHeight}
      />
    )
  }
  return (
    <View className="flex-1" style={{ paddingBottom: bottomBarHeight }}>
      <EmptyState icon={Inbox} title={model.emptyLabel} />
    </View>
  )
}

/** Before Tasks knows the host supports it: offline, a failed probe, an old desktop, or still checking. */
export function renderMobileTasksSupportState(
  model: ConnectionPresentationModel,
  bottomBarHeight: number
) {
  const { t } = model
  if (model.tasksUnsupported) {
    return (
      <HostUpdateNotice
        hostId={model.hostId || undefined}
        variant="screen"
        feature={t('tasks.listSurface.needsNewerOrca', 'Tasks needs a newer version.')}
        bottomInset={bottomBarHeight}
      />
    )
  }
  if (model.connState !== 'connected') {
    return <MobileTasksOfflineState hostId={model.hostId} bottomInset={bottomBarHeight} />
  }
  if (model.error) {
    return (
      <MobileLoadErrorState
        error={model.error}
        onRetry={model.retryTasksHydration}
        bottomInset={bottomBarHeight}
      />
    )
  }
  return (
    <MobileTasksLoadingState
      label={t('tasks.listState.loading', 'Loading tasks…')}
      bottomInset={bottomBarHeight}
    />
  )
}

// Paper Progress: the 20 spinner naming what loads, centred where the list will be.
function MobileTasksLoadingState({ label, bottomInset }: { label: string; bottomInset: number }) {
  return (
    <View className="flex-1 items-center justify-center" style={{ paddingBottom: bottomInset }}>
      <Spinner label={label} />
    </View>
  )
}

function MobileTasksOfflineState({ hostId, bottomInset }: { hostId: string; bottomInset: number }) {
  const forceReconnect = useForceReconnect()
  return (
    <MobileOfflineState
      onReconnect={forceReconnect && hostId ? () => void forceReconnect(hostId) : null}
      bottomInset={bottomInset}
    />
  )
}

/** Over the last list while the desktop can't be reached, with when those rows were read. */
export function MobileTasksOfflineBanner({ model }: { model: ConnectionPresentationModel }) {
  const { hostId } = model
  const forceReconnect = useForceReconnect()
  const hostName = useHostDisplay(useHostProfile(hostId)).title
  const banner = useHostOfflineBanner({
    client: model.client,
    connState: model.connState,
    lastConnectedAt: model.lastConnectedAt,
    outage: isConnectionOutage(model.headerVerdict),
    forceReconnect: forceReconnect && hostId ? () => void forceReconnect(hostId) : null,
    hasData: model.showsKeptRows,
    asOf: model.rowsReadAt
  })
  if (!banner) {
    return null
  }
  return (
    <HostOfflineBanner
      hostName={hostName}
      offline={banner.offline}
      asOf={banner.asOf}
      onRetry={banner.retry}
    />
  )
}
