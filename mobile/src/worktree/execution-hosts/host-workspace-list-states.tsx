import { useLayoutEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import { CircleAlert, FolderTree, KeyRound, SlidersHorizontal, WifiOff } from 'lucide-react-native'
import { MobileNoMatchState, MobileStateView } from '../../components/feedback/MobileStateView'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import {
  isComputerOff,
  isConnectionOutage,
  verdictDisplayLabel
} from '../../transport/connection/connection-health'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  selectHostWorkspaceListState,
  type HostWorkspaceListStateInput
} from './host-workspace-list-state'
import type {
  filteredWorkspaceMatches,
  SearchFilterChange
} from '../../host-screen/workspace-list/filtered-workspace-matches'

type FilteredMatches = {
  scope: string
  result: NonNullable<ReturnType<typeof filteredWorkspaceMatches>>
  canShow: boolean
  onShow: (change: SearchFilterChange, isCurrent: () => boolean) => void
}

function FilteredSearchState({
  matches,
  onClearSearch,
  bottomInset
}: {
  matches: FilteredMatches
  onClearSearch: () => void
  bottomInset: number
}) {
  const t = useMobileTranslation()
  const { result, onShow, canShow } = matches
  const clearSearch = {
    label: t('common.noMatch.clearSearch', 'Clear search'),
    onPress: onClearSearch
  }
  const { count } = result
  const [pending, setPending] = useState<SearchFilterChange | null>(null)
  // A delayed press from a dismissed sheet must not confirm this or a later request.
  const active = useRef<SearchFilterChange | null>(null)
  // ConfirmModal dismisses immediately. Keep validating until the settings read returns.
  const latest = useRef<typeof result | null>(result)
  useLayoutEffect(() => {
    latest.current = result
    return () => {
      latest.current = null
    }
  }, [result])
  useLayoutEffect(() => {
    if (!pending) {
      return
    }
    if (!result.isCurrent(pending)) {
      setPending(null)
      return
    }
    active.current = pending
    return () => {
      active.current = null
    }
  }, [pending, result])
  return (
    <>
      <MobileStateView
        icon={SlidersHorizontal}
        title={
          count === 1
            ? t(
                'worktree.hostWorkspaceListStates.hiddenMatches_one',
                '{{count}} match hidden by filters',
                { count }
              )
            : t(
                'worktree.hostWorkspaceListStates.hiddenMatches_other',
                '{{count}} matches hidden by filters',
                { count }
              )
        }
        message={
          canShow
            ? null
            : t(
                'worktree.hostWorkspaceListStates.updateForSearch',
                'Update Orca on your computer to show these matches.'
              )
        }
        action={
          canShow
            ? {
                label: t('worktree.hostWorkspaceListStates.show', 'Show'),
                onPress: () => setPending(result.prepare())
              }
            : clearSearch
        }
        secondaryAction={canShow ? clearSearch : null}
        bottomInset={bottomInset}
      />
      <ConfirmModal
        visible={pending !== null}
        title={t('worktree.hostWorkspaceListStates.showMatches', 'Show hidden matches?')}
        message={t(
          'worktree.hostWorkspaceListStates.clearToShow',
          'This clears the filters hiding these matches on your phone and computer.'
        )}
        confirmLabel={t('worktree.hostWorkspaceListStates.clearFilters', 'Clear filters')}
        onConfirm={() => {
          if (canShow && pending && active.current === pending) {
            onShow(pending, () => latest.current?.isCurrent(pending) === true)
          }
        }}
        onCancel={() => {
          if (active.current === pending) {
            active.current = null
            setPending(null)
          }
        }}
      />
    </>
  )
}

export function HostWorkspaceListStates(
  props: HostWorkspaceListStateInput & {
    search: string
    activeFilterCount: number
    filteredMatches?: FilteredMatches | null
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
      <MobileStateView
        icon={KeyRound}
        title={t('worktree.hostWorkspaceListStates.pairingRefused', 'Pairing was refused')}
        message={t(
          'worktree.hostWorkspaceListStates.pairAgain',
          'Pair again from Orca on your computer.'
        )}
        action={{
          label: t('components.authFailedBannerActions.repair', 'Re-pair'),
          onPress: props.onRepair
        }}
        // A refusal can be a passing one (#5200): Retry is worth one tap before pairing again.
        secondaryAction={
          props.onRetryPairing
            ? { label: t('common.retry', 'Retry'), onPress: props.onRetryPairing }
            : null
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
      <MobileStateView
        icon={WifiOff}
        title={
          isComputerOff(connectionVerdict)
            ? t('worktree.hostWorkspaceListStates.computerOffline', 'This computer is offline')
            : verdictDisplayLabel(connectionVerdict, t)
        }
        message={
          (isConnectionOutage(connectionVerdict) ? connectionVerdict.detail : undefined) ??
          t(
            'worktree.hostWorkspaceListStates.checkHost',
            'Check that your computer is awake and Orca is running'
          )
        }
        action={
          props.onReconnect
            ? { label: t('common.offline.reconnect', 'Reconnect'), onPress: props.onReconnect }
            : null
        }
        bottomInset={bottomInset}
      />
    )
  }
  if (state === 'catalog-error') {
    return (
      <MobileStateView
        icon={CircleAlert}
        title={t('worktree.hostWorkspaceListStates.loadFailed', 'Couldn’t load workspaces')}
        details={props.catalogError}
        action={{ label: t('common.retry', 'Retry'), onPress: props.onRetryLoad }}
        bottomInset={bottomInset}
      />
    )
  }
  if (state === 'empty') {
    if (props.filteredMatches) {
      return (
        <FilteredSearchState
          key={JSON.stringify([props.filteredMatches.scope, props.filteredMatches.canShow])}
          matches={props.filteredMatches}
          onClearSearch={props.onClearSearch}
          bottomInset={bottomInset}
        />
      )
    }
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
      <MobileStateView
        icon={FolderTree}
        title={
          props.activeFilterCount > 0
            ? t('worktree.hostWorkspaceListStates.noFilterMatches', 'No workspaces match filters')
            : t('worktree.hostWorkspaceListStates.empty', 'No workspaces')
        }
        // The bar's + is the one way in, so the body points at it instead of repeating it.
        message={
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
            : null
        }
        bottomInset={bottomInset}
      />
    )
  }
  return null
}

/** A list this page cannot build; shown above the rows it already holds, so it never blanks. */
export function HostWorkspaceListReopen({ aboveRows }: { aboveRows: boolean }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={aboveRows ? styles.aboveRows : styles.centered}>
      <Text style={styles.emptyText}>
        {t('worktree.hostWorkspaceListStates.reopen', 'Reopen to update')}
      </Text>
      <Text style={styles.catalogErrorDetail}>
        {t(
          'worktree.hostWorkspaceListStates.reopenDetail',
          'This host lists workspaces in a way this page does not know yet.'
        )}
      </Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center'
  },
  aboveRows: {
    alignItems: 'center',
    paddingVertical: spacing.md
  },
  emptyText: {
    color: colors.textSecondary,
    fontSize: typography.bodySize
  },
  catalogErrorDetail: {
    marginTop: spacing.xs,
    paddingHorizontal: spacing.lg,
    color: colors.textMuted,
    fontSize: typography.metaSize,
    textAlign: 'center'
  }
}))
