import { ChevronRight, Plus, Trash2 } from 'lucide-react-native'
import { memo, useCallback, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { MobileSearchField } from '../components/controls/MobileSearchField'
import { RowBoundary } from '../components/feedback/RowBoundary'
import { DisclosureChevron } from '../components/list/DisclosureChevron'
import { SwipeRowActions } from '../components/list/SwipeRowActions'
import { Presence } from '../components/motion/AutoHeight'
import { ListMoves } from '../components/motion/ListMoves'
import { filterHostsByQuery } from '../host-catalog/selection/use-connected-host-picker'
import { hostDisplayName, useHostDisplay } from '../host-descriptors/use-host-display'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { homeListStylesSheet } from './home-list-styles'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useRpcClientContext } from '../transport/connection/client-context'
import type { ConnectionState } from '../transport/connection/connection-state'
import { phoneAccount } from '../account/phone-account'
import {
  OrcaUnreachableLine,
  SignedOutLine,
  UpdateNeededLine
} from '../account/screens/SignedOutLine'
import {
  canRemove,
  isOneHeldBack,
  needsUpdate,
  type HomeComputer
} from '../account/computers/account-computers'
import { usePhoneComputersState } from '../account/computers/use-account-computers'
import type { HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'
import {
  classifyHomeHostConnection,
  type HomeHostConnections
} from './home-host-connection-projection'
import { formatTimeAgo } from '../worktree/agent-lineage/agent-row-display'
import type { ConnectionVerdict } from '../transport/connection/connection-health'
import { MobileBotTextButton } from '../bots/core/MobileBotTextButton'
import { MobileHomeDesktopRow } from './MobileHomeDesktopRow'
import { useHomeUpdateSheets } from './updates/HomeUpdateSheets'
import {
  useHomeComputerUpdate,
  useReadHomeComputerUpdates,
  useUnstartedHomeUpdates
} from './updates/use-home-computer-updates'
import { MobileHomeSectionHeading } from './MobileHomeSectionHeading'

// One you used today keeps its row, so a laptop that just went to sleep never drops out of sight.
const AWAY_AFTER_MS = 24 * 60 * 60_000

type MobileHomeHostListProps = {
  autoConnectHostIds: string[]
  first: boolean
  hostAttempts: Record<string, number>
  hostLastConnected: Record<string, number | null>
  hostConnections: HomeHostConnections
  hosts: HomeComputer[]
  hostStates: Record<string, ConnectionState>
  /** Agents waiting on the user, per desktop. */
  needsYouByHost: Readonly<Record<string, number>>
  worktreeInfo: Record<string, HostWorktreeInfo>
  onOpen: (host: HomeComputer) => void
  onOpenActions: (host: HomeComputer) => void
  /** Asks first, then forgets the computer. */
  onRemove: (host: HomeComputer) => void
  onPairDesktop: () => void
  /** The Feed is on screen, so its computers are asked for updates. */
  shown: boolean
  now: number
  /** Stands in for the computers' rows until the paired list is read; "Pair a computer" stays real. */
  placeholder?: ReactNode
  /** Keeps the placeholder's room outside the card, so no empty card shows before it reveals. */
  placeholderHidden?: boolean
}

/** Home's Computers section: one line per paired computer, those long out of reach folded under
 *  "Not connected", then "Pair a computer". */
export function MobileHomeHostList(props: MobileHomeHostListProps) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const [query, setQuery] = useState('')
  const searchable = props.hosts.length > 1
  const hosts = useMemo(
    () =>
      searchable
        ? filterHostsByQuery(props.hosts, query, (host) => hostDisplayName(host))
        : props.hosts,
    [props.hosts, query, searchable]
  )
  const [awayOpen, setAwayOpen] = useState(false)
  const account = usePhoneComputersState()
  const online = new Set(
    account.list?.computers.filter((one) => one.online).map((one) => one.publicKey)
  )
  const droppedAt = useDroppedAt(props.hostStates)
  useReadHomeComputerUpdates(props.hostStates, props.shown)
  const updates = useHomeUpdateSheets((id) => props.hostStates[id] === 'connected')
  const { openOne } = updates
  const openUpdate = useCallback(
    (host: HomeComputer, name: string) => openOne({ id: host.id, name }),
    [openOne]
  )
  const unstarted = useUnstartedHomeUpdates(
    props.hosts.map((host) => host.id).filter((id) => props.hostStates[id] === 'connected')
  )
  // The stored times are when a connection began; one that just ended was seen now.
  const lastSeen = (host: HomeComputer) =>
    Math.max(host.lastConnected, props.hostLastConnected[host.id] ?? 0, droppedAt[host.id] ?? 0)
  const active: HomeComputer[] = []
  const away: HomeComputer[] = []
  for (const host of hosts) {
    const on = props.hostStates[host.id] === 'connected' || online.has(host.publicKeyB64)
    if (props.now - lastSeen(host) > AWAY_AFTER_MS && !on) {
      away.push(host)
    } else {
      active.push(host)
    }
  }
  // One row needs no fold, and a list with nothing else would hide every computer.
  const folds = away.length > 1 && active.length > 0
  const shown = folds ? active : hosts
  // Orca must confirm a new computer. An opened one takes only a pass that is still good, also from Orca.
  const waitsForOrca =
    account.problem === 'unreachable' &&
    (isOneHeldBack(props.hosts, account) ||
      (props.hosts.some((host) => host.openedBy && props.hostStates[host.id] !== 'connected') &&
        (phoneAccount.heldSession()?.phonePass?.expiresAt ?? 0) <= props.now))
  const row = (host: HomeComputer, folded = false) => (
    <RowBoundary key={host.id} of={[host]}>
      <MobileHomeHostRow
        item={host}
        autoConnectHostIds={props.autoConnectHostIds}
        hostAttempts={props.hostAttempts}
        hostLastConnected={props.hostLastConnected}
        hostConnections={props.hostConnections}
        hostStates={props.hostStates}
        needsYou={props.needsYouByHost[host.id] ?? 0}
        worktreeInfo={props.worktreeInfo}
        seenAgo={folded ? formatTimeAgo(lastSeen(host), props.now, t) : undefined}
        onOpen={props.onOpen}
        onOpenActions={props.onOpenActions}
        onOpenUpdate={openUpdate}
        updateSheetOpen={updates.isOpenFor(host.id)}
        onRemove={canRemove(host, account) ? props.onRemove : undefined}
      />
    </RowBoundary>
  )
  return (
    <>
      <MobileHomeSectionHeading
        prominent
        title={t('home.listHeader.computersHeading', 'Computers')}
        first={props.first}
        action={
          unstarted.length > 1 ? (
            <MobileBotTextButton
              accent
              label={t('host.updates.updateAll', 'Update all')}
              onPress={() =>
                updates.openAll(
                  props.hosts
                    .filter((host) => unstarted.includes(host.id))
                    .map((host) => ({ id: host.id, name: host.name }))
                )
              }
            />
          ) : undefined
        }
      />
      {searchable ? (
        <MobileSearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('components.hostPicker.search', 'Search computers')}
          style={homeListStyles.search}
        />
      ) : null}
      {props.placeholderHidden ? props.placeholder : null}
      {shown.map((host) => row(host))}
      {folds ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: awayOpen }}
            onPress={() => setAwayOpen(!awayOpen)}
            style={({ pressed }) => [homeListStyles.row, styles.pair, pressed && styles.pressed]}
          >
            <View style={[homeListStyles.status, styles.pairLane]}>
              <DisclosureChevron expanded={awayOpen} collapsedDeg={0} expandedDeg={90}>
                <ChevronRight size={16} color={colors.textMuted} />
              </DisclosureChevron>
            </View>
            <Text style={styles.awayText}>
              {t('hostScreen.hostScreenHeader.notConnected', 'Not connected')}
            </Text>
            <Text style={styles.awayCount}>{away.length}</Text>
          </Pressable>
          <Presence>{awayOpen ? away.map((host) => row(host, true)) : null}</Presence>
        </>
      ) : null}
      {props.placeholderHidden ? null : props.placeholder}
      <Pressable
        accessibilityRole="button"
        onPress={props.onPairDesktop}
        style={({ pressed }) => [homeListStyles.row, styles.pair, pressed && styles.pressed]}
      >
        <View style={[homeListStyles.status, styles.pairLane]}>
          <Plus size={16} color={colors.accentBlue} strokeWidth={2.4} />
        </View>
        <Text style={styles.pairText}>{t('home.computers.pairComputer', 'Pair a computer')}</Text>
      </Pressable>
      {waitsForOrca ? <OrcaUnreachableLine /> : null}
      {!waitsForOrca && needsUpdate(props.hosts, account) ? <UpdateNeededLine /> : null}
      <SignedOutLine />
      <ListMoves inline data={props.hosts} />
      {updates.sheets}
    </>
  )
}

/** When each computer's connection last ended while Home was open. */
function useDroppedAt(
  states: Readonly<Record<string, ConnectionState>>
): Readonly<Record<string, number>> {
  const [dropped, setDropped] = useState<Readonly<Record<string, number>>>({})
  const connected = Object.keys(states)
    .filter((id) => states[id] === 'connected')
    .sort()
    .join('\n')
  // Before paint, so a computer never folds away for a frame as it drops.
  useLayoutEffect(
    () => () => {
      const at = Date.now()
      const ids = connected.split('\n').filter(Boolean)
      setDropped((last) => ({ ...last, ...Object.fromEntries(ids.map((id) => [id, at])) }))
    },
    [connected]
  )
  return dropped
}

type MobileHomeHostRowProps = Pick<
  MobileHomeHostListProps,
  | 'autoConnectHostIds'
  | 'hostAttempts'
  | 'hostLastConnected'
  | 'hostConnections'
  | 'hostStates'
  | 'worktreeInfo'
  | 'onOpen'
  | 'onOpenActions'
> & {
  item: HomeComputer
  needsYou: number
  seenAgo: string | undefined
  onOpenUpdate: (host: HomeComputer, name: string) => void
  updateSheetOpen: boolean
  /** None for one that is on the account. */
  onRemove: MobileHomeHostListProps['onRemove'] | undefined
}

const MobileHomeHostRow = memo(function MobileHomeHostRow(props: MobileHomeHostRowProps) {
  const { item, onOpen, onOpenActions, onOpenUpdate, onRemove } = props
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { isUserDisconnected } = useRpcClientContext()
  const { state, verdict } = item.unopened
    ? unopenedConnection(item.unopened.online, t)
    : classifyHomeHostConnection(item, props, t, isUserDisconnected)
  const connection = props.hostConnections[item.id]
  const open = useCallback(() => onOpen(item), [item, onOpen])
  const openActions = useCallback(() => onOpenActions(item), [item, onOpenActions])
  const name = useHostDisplay(item).title
  const openUpdate = useCallback(() => onOpenUpdate(item, name), [item, name, onOpenUpdate])
  const update = useHomeComputerUpdate(
    item.id,
    props.hostStates[item.id] === 'connected',
    props.updateSheetOpen,
    openUpdate
  )

  const line = (press: () => void) => (
    <MobileHomeDesktopRow
      host={item}
      credentialStatus={item.credentialStatus}
      state={state}
      verdict={verdict}
      path={item.unopened ? undefined : (connection?.path ?? 'lan')}
      worktreeInfo={props.worktreeInfo[item.id]}
      needsYou={props.needsYou}
      seenAgo={props.seenAgo}
      update={update}
      onPress={press}
      onLongPress={onRemove || item.profile ? openActions : undefined}
    />
  )
  if (props.seenAgo === undefined || !onRemove) {
    return line(open)
  }
  // Old pairings pile up here, so clearing one out is a swipe.
  return (
    <SwipeRowActions
      inMenu
      trailing={[
        {
          label: t('common.remove', 'Remove'),
          accessibilityLabel: t('home.screen.removeComputerTitle', 'Remove computer'),
          icon: Trash2,
          background: colors.statusRed,
          foreground: colors.onAccent,
          onPress: () => onRemove(item)
        }
      ]}
    >
      {(guardPress) => <View style={styles.swipeCell}>{line(guardPress(open))}</View>}
    </SwipeRowActions>
  )
})

/** A computer the phone holds no connection to: the service says whether it is on. */
function unopenedConnection(
  online: boolean,
  t: Translate
): { state: ConnectionState; verdict: ConnectionVerdict } {
  return online
    ? {
        state: 'connected',
        verdict: { kind: 'normal', label: t('account.computers.online', 'Online') }
      }
    : {
        state: 'disconnected',
        verdict: { kind: 'normal', label: t('agents.sections.offline', 'Offline') }
      }
}

const stylesSheet = themedStyleSheet((colors) => ({
  pair: { alignItems: 'center', minHeight: 46 },
  // The row centres its one line, so the lane drops the title offset two-line rows need.
  pairLane: { marginTop: 0 },
  pressed: { backgroundColor: colors.translucentFill },
  awayText: { ...type.rowTitle, flex: 1, color: colors.textSecondary },
  awayCount: {
    ...type.rowSubtitle,
    paddingRight: spacing.lg,
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  },
  // Opaque, so Remove stays hidden until the row slides.
  swipeCell: { backgroundColor: colors.groupedPage },
  pairText: { ...type.rowTitle, color: colors.accentBlue }
}))
