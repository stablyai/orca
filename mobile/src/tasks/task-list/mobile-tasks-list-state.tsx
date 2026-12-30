import { Inbox } from 'lucide-react-native'
import {
  HostOfflineBanner,
  useHostOfflineBanner
} from '../../components/host-connection/HostOfflineBanner'
import {
  MobileLoadErrorState,
  MobileNoMatchState,
  MobileOfflineState,
  MobileStateView
} from '../../components/feedback/MobileStateView'
import { useForceReconnect } from '../../transport/connection/host-client-hooks'
import { isConnectionOutage } from '../../transport/connection/connection-health'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useHostProfile } from '../../host-catalog/use-host-profile'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { clearMobileTasksListSearch } from '../screen/mobile-tasks-search-control'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { SetUpGitHub } from '../screen/set-up-github'

export function ignoreKeptRowPress(): void {}

/** True when the list body itself shows the load failure, so the banner above must not repeat it. */
export function mobileTasksListShowsError(model: ConnectionPresentationModel): boolean {
  if (!model.error) {
    return false
  }
  if (!model.tasksSupported) {
    return true
  }
  if (model.loading || (model.displayedEntries.length === 0 && model.streamsLoadingMore)) {
    return false
  }
  if (model.provider === 'github' && model.githubMode === 'project') {
    return false
  }
  if (model.provider === 'linear') {
    return model.linearIssuesForView.length === 0
  }
  return model.displayedEntries.length === 0
}

/** The task list's loading, failed, no-match and empty bodies; null once there are rows to draw. */
export function renderMobileTasksListState(
  model: ConnectionPresentationModel,
  itemCount: number,
  bottomBarHeight: number
) {
  const { t } = model
  if (model.loading || (itemCount === 0 && model.streamsLoadingMore)) {
    return (
      <MobileStateView
        loading
        title={t('tasks.listState.loading', 'Loading tasks…')}
        bottomInset={bottomBarHeight}
      />
    )
  }
  if (itemCount > 0) {
    return null
  }
  // Keep Clear search available when a zero-match search hits a pagination error or GitHub window limit.
  const searchLoadMoreNotice =
    model.hasSearch &&
    !model.listsGitHub &&
    Boolean(model.streamLoadMoreNotice) &&
    model.error === model.streamLoadMoreNotice
  if (model.githubNeedsSetup) {
    return <SetUpGitHub model={model} bottomInset={bottomBarHeight} />
  }
  if (model.error && !searchLoadMoreNotice) {
    return (
      <MobileLoadErrorState
        error={model.error}
        onRetry={() => void model.refreshTasks()}
        bottomInset={bottomBarHeight}
      />
    )
  }
  if (model.hasSearch) {
    const canActOnStreams =
      !model.listsGitHub && model.taskUiReady && !model.streamsReading && !model.refreshing
    const secondaryAction =
      canActOnStreams && model.streamCanRetryLoadMore
        ? {
            label: t('common.retry', 'Retry'),
            onPress: () => void model.retryLoadMoreTaskStreams()
          }
        : canActOnStreams && model.streamsHasMore
          ? {
              label: t('tasks.providerItemList.showMore', 'Show more'),
              onPress: () => void model.loadMoreTaskStreams()
            }
          : undefined
    return (
      <MobileNoMatchState
        message={searchLoadMoreNotice ? model.error : model.emptyLabel}
        onClear={() => clearMobileTasksListSearch(model)}
        secondaryAction={secondaryAction}
        bottomInset={bottomBarHeight}
      />
    )
  }
  return <MobileStateView icon={Inbox} title={model.emptyLabel} bottomInset={bottomBarHeight} />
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
  if (model.connState !== 'connected' && !model.waitingForHost) {
    return <MobileTasksOfflineState hostId={model.hostId} bottomInset={bottomBarHeight} />
  }
  if (model.connState === 'connected' && model.error) {
    return (
      <MobileLoadErrorState
        error={model.error}
        onRetry={model.retryTasksHydration}
        bottomInset={bottomBarHeight}
      />
    )
  }
  return (
    <MobileStateView
      loading
      title={t('tasks.listState.loading', 'Loading tasks…')}
      bottomInset={bottomBarHeight}
    />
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
