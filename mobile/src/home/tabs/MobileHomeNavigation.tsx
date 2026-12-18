import { useRouter } from 'expo-router'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Alert } from 'react-native'
import { MobileArtifacts } from '../../artifacts/MobileArtifacts'
import { useArtifactHosts } from '../../artifacts/use-artifact-hosts'
import { PickerModal } from '../../components/sheets/PickerModal'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useConnectedHostPicker } from '../../host-catalog/selection/use-connected-host-picker'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useOpenMobileTasks } from '../../tasks/use-open-mobile-tasks'
import { HOME_BAR_SLOTS, useHomeTabOrder } from './home-tab-order'
import type { HomeBarItemId, HomeTabId } from './home-tabs'
import { HomeMoreSheet } from './HomeMoreSheet'
import { MobileHomeTabBar, type HomeTabBadges } from './MobileHomeTabBar'

/** Home's tab bar, its More sheet, and what each destination opens. */
export function MobileHomeNavigation(props: {
  focused: boolean
  active: HomeTabId
  bottomInset: number
  agentsBadge: number
  botsBadge: number
  activityBadge: number
  connectedHosts: HostProfile[]
  onSelect: (tab: HomeTabId) => void
}) {
  const { agentsBadge, botsBadge, activityBadge, connectedHosts, onSelect } = props
  const t = useMobileTranslation()
  const router = useRouter()
  const order = useHomeTabOrder()
  const [moreOpen, setMoreOpen] = useState(false)
  const afterMore = useRef<HomeBarItemId | 'settings' | null>(null)
  const openTasks = useOpenMobileTasks()
  const tasksPicker = useConnectedHostPicker(connectedHosts)
  const artifactsInBar = order.indexOf('artifacts') < HOME_BAR_SLOTS
  const artifactRequest = useRef(0)
  const artifacts = useArtifactHosts(connectedHosts, moreOpen)
  const artifactPicker = useConnectedHostPicker(artifacts.hosts)
  const [artifactHostId, setArtifactHostId] = useState<string | null>(null)
  const badges = useMemo<HomeTabBadges>(
    () => ({ agents: agentsBadge, bots: botsBadge, activity: activityBadge }),
    [agentsBadge, botsBadge, activityBadge]
  )

  const showArtifacts = (hosts: HostProfile[]) => {
    if (hosts.length === 0) {
      Alert.alert(
        t('home.more.artifactsNeedsComputer', 'Connect a computer with Artifacts to see them')
      )
    } else {
      artifactPicker.pickHost(setArtifactHostId, hosts)
    }
  }

  // Ignore a late reply after navigation or a connection change.
  const hostIds = useMemo(
    () => JSON.stringify(connectedHosts.map((host) => host.id)),
    [connectedHosts]
  )
  useLayoutEffect(
    () => () => {
      artifactRequest.current++
    },
    [props.focused, props.active, hostIds]
  )

  const open = (id: HomeBarItemId | 'settings') => {
    const request = ++artifactRequest.current
    if (id === 'settings') {
      router.push('/settings')
    } else if (id === 'tasks') {
      if (connectedHosts.length === 0) {
        Alert.alert(t('home.more.tasksNeedsComputer', 'Connect a computer to see its tasks'))
      } else {
        tasksPicker.pickHost((hostId) => openTasks(hostId))
      }
    } else if (id === 'artifacts') {
      if (artifactsInBar) {
        void artifacts.refresh().then((hosts) => {
          if (request === artifactRequest.current) {
            showArtifacts(hosts)
          }
        })
      } else {
        showArtifacts(artifacts.hosts)
      }
    } else {
      onSelect(id)
    }
  }

  const openFromMore = useCallback(
    (id: HomeBarItemId | 'settings') => {
      if (id === 'settings' || id === 'tasks' || id === 'artifacts') {
        // A picker, alert or screen follows, and iOS can't present it over the sheet.
        afterMore.current = id
      } else {
        onSelect(id)
      }
      setMoreOpen(false)
    },
    [onSelect]
  )
  const closeMore = useCallback(() => setMoreOpen(false), [])

  return (
    <>
      <MobileHomeTabBar
        order={order}
        active={props.active}
        bottomInset={props.bottomInset}
        badges={badges}
        moreOpen={moreOpen}
        onSelect={open}
        onMore={() => {
          artifactRequest.current++
          setMoreOpen(true)
        }}
      />
      <HomeMoreSheet
        visible={moreOpen}
        order={order}
        active={props.active}
        bottomInset={props.bottomInset}
        badges={badges}
        showArtifacts={artifactsInBar || artifacts.hosts.length > 0}
        onOpen={openFromMore}
        onClose={closeMore}
        onAfterClose={() => {
          const next = afterMore.current
          afterMore.current = null
          if (next) {
            open(next)
          }
        }}
      />
      {artifactHostId ? (
        <MobileArtifacts
          host={connectedHosts.find((host) => host.id === artifactHostId)}
          onClose={() => setArtifactHostId(null)}
        />
      ) : null}
      <PickerModal
        title={t('home.more.artifactsOn', 'Open Artifacts on')}
        {...artifactPicker.pickerProps}
      />
      <PickerModal
        title={t('home.listFooter.openTasksOn', 'Open Tasks on')}
        {...tasksPicker.pickerProps}
      />
    </>
  )
}
