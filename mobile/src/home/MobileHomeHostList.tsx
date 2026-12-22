import { Plus } from 'lucide-react-native'
import { memo, useCallback, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { homeListStylesSheet } from './home-list-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import type { HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'
import {
  classifyHomeHostConnection,
  type HomeHostConnections
} from './home-host-connection-projection'
import { MobileHomeDesktopRow } from './MobileHomeDesktopRow'
import { MobileHomeSectionHeading } from './MobileHomeSectionHeading'

type MobileHomeHostListProps = {
  autoConnectHostIds: string[]
  first: boolean
  hostAttempts: Record<string, number>
  hostLastConnected: Record<string, number | null>
  hostConnections: HomeHostConnections
  hosts: HostCatalogEntry[]
  hostStates: Record<string, ConnectionState>
  /** Agents waiting on the user, per desktop. */
  needsYouByHost: Readonly<Record<string, number>>
  worktreeInfo: Record<string, HostWorktreeInfo>
  onOpen: (host: HostCatalogEntry) => void
  onOpenActions: (host: HostCatalogEntry) => void
  onPairDesktop: () => void
  /** Stands in for the computers' rows until the paired list is read; "Pair a computer" stays real. */
  placeholder?: ReactNode
  /** Keeps the placeholder's room outside the card, so no empty card shows before it reveals. */
  placeholderHidden?: boolean
}

/** Home's Computers section: one line per paired computer, then "Pair a computer". */
export function MobileHomeHostList(props: MobileHomeHostListProps) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  return (
    <>
      <MobileHomeSectionHeading
        prominent
        title={t('home.listHeader.computersHeading', 'Computers')}
        first={props.first}
      />
      {props.placeholderHidden ? props.placeholder : null}
      {props.hosts.map((host) => (
        <MobileHomeHostRow
          key={host.id}
          item={host}
          autoConnectHostIds={props.autoConnectHostIds}
          hostAttempts={props.hostAttempts}
          hostLastConnected={props.hostLastConnected}
          hostConnections={props.hostConnections}
          hostStates={props.hostStates}
          needsYou={props.needsYouByHost[host.id] ?? 0}
          worktreeInfo={props.worktreeInfo}
          onOpen={props.onOpen}
          onOpenActions={props.onOpenActions}
        />
      ))}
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
    </>
  )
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
> & { item: HostCatalogEntry; needsYou: number }

const MobileHomeHostRow = memo(function MobileHomeHostRow(props: MobileHomeHostRowProps) {
  const { item, onOpen, onOpenActions } = props
  const t = useMobileTranslation()
  const { state, verdict } = classifyHomeHostConnection(item, props, t)
  const connection = props.hostConnections[item.id]
  const open = useCallback(() => onOpen(item), [item, onOpen])
  const openActions = useCallback(() => onOpenActions(item), [item, onOpenActions])

  return (
    <MobileHomeDesktopRow
      host={item}
      credentialStatus={item.credentialStatus}
      state={state}
      verdict={verdict}
      path={connection?.path ?? 'lan'}
      worktreeInfo={props.worktreeInfo[item.id]}
      needsYou={props.needsYou}
      onPress={open}
      onLongPress={openActions}
    />
  )
})

const stylesSheet = themedStyleSheet((colors) => ({
  pair: { alignItems: 'center', minHeight: 46 },
  // The row centres its one line, so the lane drops the title offset two-line rows need.
  pairLane: { marginTop: 0 },
  pressed: { backgroundColor: colors.translucentFill },
  pairText: { ...type.rowTitle, color: colors.accentBlue }
}))
