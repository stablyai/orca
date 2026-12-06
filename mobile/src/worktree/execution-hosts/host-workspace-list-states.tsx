import { CircleAlert, FolderTree, KeyRound, WifiOff, type LucideIcon } from 'lucide-react-native'
import { MobileNoMatchState, MobileStateView } from '../../components/feedback/MobileStateView'
import { EmptyState, type EmptyStateAction } from '../../ui/components/EmptyState'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import {
  isConnectionOutage,
  verdictDisplayLabel
} from '../../transport/connection/connection-health'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  selectHostWorkspaceListState,
  type HostWorkspaceListStateInput
} from './host-workspace-list-state'

export function HostWorkspaceListStates(
  props: HostWorkspaceListStateInput & {
    search: string
    activeFilterCount: number
    bottomInset: number
    /** A search's paused bots the Bot options hide, when nothing else matched. */
    pausedBotMatches?: number
    onShowPausedBots?: () => void
    onClearSearch: () => void
    onReconnect: (() => void) | null
    onRetryPairing: (() => void) | null
    /** A workspace can start here, from the bar's +. */
    canCreate: boolean
    onClearFilters: () => void
    onRetryLoad: () => void
    onRepair: () => void
  }
) {
  const t = useMobileTranslation()
  const { bottomInset } = props
  const state = selectHostWorkspaceListState(props)
  if (state === 'auth-failed') {
    return (
      <ListState
        icon={KeyRound}
        title={t('worktree.hostWorkspaceListStates.pairingRefused', 'Pairing was refused')}
        body={t(
          'worktree.hostWorkspaceListStates.pairAgain',
          'Pair again from Orca on your computer.'
        )}
        action={{
          label: t('components.authFailedBannerActions.repair', 'Re-pair'),
          onPress: props.onRepair
        }}
        // A refusal can be a passing one (#5200): Retry is worth one tap before pairing again.
        link={
          props.onRetryPairing
            ? { label: t('common.retry', 'Retry'), onPress: props.onRetryPairing }
            : undefined
        }
        bottomInset={bottomInset}
      />
    )
  }
  if (state === 'loading') {
    return (
      <MobileStateView
        loading
        title={t('worktree.hostWorkspaceListStates.loading', 'Loading workspaces…')}
        bottomInset={bottomInset}
      />
    )
  }
  if (state === 'unreachable') {
    const { connectionVerdict } = props
    return (
      <ListState
        icon={WifiOff}
        title={verdictDisplayLabel(connectionVerdict, t)}
        body={
          (isConnectionOutage(connectionVerdict) ? connectionVerdict.detail : undefined) ??
          t(
            'worktree.hostWorkspaceListStates.checkHost',
            'Check that your computer is awake and Orca is running'
          )
        }
        action={
          props.onReconnect
            ? { label: t('common.offline.reconnect', 'Reconnect'), onPress: props.onReconnect }
            : undefined
        }
        bottomInset={bottomInset}
      />
    )
  }
  if (state === 'catalog-error') {
    return (
      <ListState
        icon={CircleAlert}
        title={t('worktree.hostWorkspaceListStates.loadFailed', 'Couldn’t load workspaces')}
        body={props.catalogError ?? undefined}
        action={{ label: t('common.retry', 'Retry'), onPress: props.onRetryLoad }}
        bottomInset={bottomInset}
      />
    )
  }
  if (state === 'empty') {
    const paused = props.pausedBotMatches ?? 0
    return props.search ? (
      paused > 0 && props.onShowPausedBots ? (
        <MobileNoMatchState
          message={t('bots.search.pausedMatches', '{{count}} paused matches', {
            count: paused,
            defaultValue_one: '{{count}} paused match'
          })}
          onClear={props.onShowPausedBots}
          clearLabel={t('bots.search.showPausedAction', 'Show paused')}
          bottomInset={bottomInset}
        />
      ) : (
        <MobileNoMatchState onClear={props.onClearSearch} bottomInset={bottomInset} />
      )
    ) : (
      <ListState
        icon={FolderTree}
        title={
          props.activeFilterCount > 0
            ? t('worktree.hostWorkspaceListStates.noFilterMatches', 'No workspaces match filters')
            : t('worktree.hostWorkspaceListStates.empty', 'No workspaces')
        }
        // The bar's + is the one way in, so the body points at it instead of repeating it.
        body={
          props.activeFilterCount === 0 && props.canCreate
            ? t('worktree.hostWorkspaceListStates.tapPlusToStart', 'Tap + to start one')
            : undefined
        }
        action={
          props.activeFilterCount > 0
            ? {
                label: t('worktree.hostWorkspaceListStates.clearFilters', 'Clear filters'),
                onPress: props.onClearFilters
              }
            : undefined
        }
        bottomInset={bottomInset}
      />
    )
  }
  return null
}

// Centred over what the bottom bar leaves free.
function ListState(props: {
  icon: LucideIcon
  title: string
  body?: string
  action?: EmptyStateAction
  link?: EmptyStateAction
  bottomInset: number
}) {
  return (
    <View className="flex-1" style={{ paddingBottom: props.bottomInset }}>
      <EmptyState
        icon={props.icon}
        title={props.title}
        body={props.body}
        action={props.action}
        link={props.link}
      />
    </View>
  )
}

/** A list this page cannot build; shown above the rows it already holds, so it never blanks. */
export function HostWorkspaceListReopen({ aboveRows }: { aboveRows: boolean }) {
  const t = useMobileTranslation()
  return (
    <View className={aboveRows ? 'items-center py-3' : 'flex-1 items-center justify-center'}>
      <Text variant="subhead" tone="muted">
        {t('worktree.hostWorkspaceListStates.reopen', 'Reopen to update')}
      </Text>
      <Text variant="footnote" tone="muted" className="mt-1 px-4 text-center">
        {t(
          'worktree.hostWorkspaceListStates.reopenDetail',
          'This host lists workspaces in a way this page does not know yet.'
        )}
      </Text>
    </View>
  )
}
