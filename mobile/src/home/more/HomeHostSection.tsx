import { useMemo, useState, type ReactNode } from 'react'
import { Animated as ScrollAnimated, RefreshControl, View } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { hostPickerOptions } from '../../host-catalog/selection/use-connected-host-picker'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { RpcRefusedError } from '../../transport/rpc/rpc-refused-error'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import { useHomeTabComputer, useHomeTabHost } from '../tabs/MobileHomeTabComputer'
import {
  MobileHomeTabHeader,
  MobileHomeTabTitle,
  useMobileHomeTabTitle
} from '../tabs/MobileHomeTabHeader'
import { homeSectionStylesSheet } from './home-section-styles'

export type HomeHostSectionHosts = {
  hosts: readonly HostProfile[]
  connectedHosts: readonly HostProfile[]
  hostStates: Record<string, ConnectionState>
}

/** A More section that shows one computer at a time, as Automations does, with pull to refresh. */
export function HomeHostSection(
  props: HomeHostSectionHosts & {
    title: string
    icon: LucideIcon
    pickerTitle: string
    bottomInset: number
    trailing?: ReactNode
    onRefresh?: () => Promise<unknown>
    children: (host: { id: string; client: RpcClient }) => ReactNode
  }
) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(homeSectionStylesSheet)
  const colors = useMobileColors()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const tabTitle = useMobileHomeTabTitle({ refreshable: props.onRefresh != null })
  const { host, pick } = useHomeTabHost(props.hosts, props.connectedHosts)
  const hostTitle = useHostDisplay(host).title
  const { client } = useHostClient(host?.id)
  const state = host ? (props.hostStates[host.id] ?? 'disconnected') : null
  const options = useMemo(() => hostPickerOptions(t, [...props.hosts]), [props.hosts, t])
  const { computer, picker } = useHomeTabComputer({
    label: hostTitle,
    state,
    pickerTitle: props.pickerTitle,
    options,
    selected: host?.id ?? '',
    onPick: pick,
    chooseLabel: t('home.tabs.chooseComputer', '{{desktop}}, choose another computer', {
      desktop: hostTitle
    })
  })
  const [refreshing, setRefreshing] = useState(false)
  const { onRefresh } = props
  const body =
    !host || !client ? (
      <MobileStateView
        icon={props.icon}
        title={props.title}
        message={t('home.more.pairComputer', 'Pair a computer to see this here.')}
      />
    ) : state !== 'connected' ? (
      <MobileStateView
        icon={props.icon}
        title={props.title}
        message={t('home.more.connectComputer', 'Connect {{desktop}} to see this here.', {
          desktop: hostTitle
        })}
      />
    ) : (
      props.children({ id: host.id, client })
    )
  return (
    <>
      <MobileHomeTabHeader
        title={props.title}
        tabTitle={tabTitle}
        computer={host ? computer : null}
        trailing={props.trailing}
      />
      <ScrollAnimated.ScrollView
        {...tabTitle.scrollProps}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          { paddingBottom: props.bottomInset },
          isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
        ]}
        refreshControl={
          onRefresh ? (
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true)
                void onRefresh().finally(() => setRefreshing(false))
              }}
              tintColor={colors.textSecondary}
              colors={[colors.textSecondary]}
            />
          ) : undefined
        }
      >
        <MobileHomeTabTitle
          title={props.title}
          tabTitle={tabTitle}
          computer={host ? computer : null}
        />
        <View style={styles.content}>{body}</View>
      </ScrollAnimated.ScrollView>
      {picker}
    </>
  )
}

/** A section read's failure: an older Topo that lacks the method, or the host's own message. */
export function HomeSectionReadError(props: {
  icon: LucideIcon
  error: Error
  onRetry: () => void
}) {
  const t = useMobileTranslation()
  const outdated =
    props.error instanceof RpcRefusedError &&
    isMobileMethodUnavailableError(props.error.code, props.error.message)
  return (
    <MobileStateView
      icon={props.icon}
      title={
        outdated
          ? t('home.more.needsUpdate', 'Needs a newer Topo')
          : t('home.more.loadFailed', 'Couldn’t load this')
      }
      message={
        outdated
          ? t('home.more.needsUpdateMessage', 'Update Topo on your computer to see this here.')
          : props.error.message
      }
      action={outdated ? null : { label: t('common.retry', 'Retry'), onPress: props.onRetry }}
    />
  )
}
