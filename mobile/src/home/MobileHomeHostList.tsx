import { Plus } from 'lucide-react-native'
import { Fragment, memo, useCallback } from 'react'
import { View } from 'react-native'
import { ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { HostCatalogEntry } from '../host-catalog/host-profile'
import type { HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'
import {
  classifyHomeHostConnection,
  type HomeHostConnections
} from './home-host-connection-projection'
import { homeListStylesSheet } from './home-list-styles'
import { MobileHomeDesktopRow } from './MobileHomeDesktopRow'
import type { HomeRelayedServer } from './home-relayed-servers'
import { MobileHomeRelayedServerRow } from './MobileHomeRelayedServerRow'
import { MobileHomeSectionHeading } from './MobileHomeSectionHeading'
import { useThemedStyles } from '../theme/themed-styles'

type MobileHomeHostListProps = {
  autoConnectHostIds: string[]
  first: boolean
  hostAttempts: Record<string, number>
  hostLastConnected: Record<string, number | null>
  hostConnections: HomeHostConnections
  hosts: HostCatalogEntry[]
  /** Servers reached through a paired desktop, each listed as its own computer. */
  relayedServers?: readonly HomeRelayedServer[]
  hostStates: Record<string, ConnectionState>
  /** Agents waiting on the user, per desktop. */
  needsYouByHost: Readonly<Record<string, number>>
  worktreeInfo: Record<string, HostWorktreeInfo>
  onOpen: (host: HostCatalogEntry) => void
  onOpenActions: (host: HostCatalogEntry) => void
  onPairDesktop: () => void
}

/** Home's Computers section: one row per paired computer, then servers they relay, then "Pair a computer". */
export function MobileHomeHostList(props: MobileHomeHostListProps) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  return (
    <>
      <MobileHomeSectionHeading
        flush
        title={t('home.listHeader.computersHeading', 'Computers')}
        first={props.first}
      />
      <View style={homeListStyles.group}>
        {props.hosts.map((host) => (
          <Fragment key={host.id}>
            <MobileHomeHostRow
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
            <View style={homeListStyles.separator} />
          </Fragment>
        ))}
        {props.relayedServers?.map((server) => (
          <Fragment key={server.key}>
            <MobileHomeRelayedServerRow server={server} />
            <View style={homeListStyles.separator} />
          </Fragment>
        ))}
        <ListRow
          title={t('home.computers.pairComputer', 'Pair a computer')}
          accent
          leading={<Plus size={18} color={colors.accent} />}
          onPress={props.onPairDesktop}
        />
      </View>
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
