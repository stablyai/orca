import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Alert, Platform, View } from 'react-native'
import { useArtifactLibraryFrame } from '../../artifacts/artifact-library-frame'
import { useArtifactHosts, type ArtifactOffer } from '../../artifacts/use-artifact-hosts'
import { PickerModal } from '../../components/sheets/PickerModal'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useConnectedHostPicker } from '../../host-catalog/selection/use-connected-host-picker'
import { SideRail, useSideRailStrip } from '../../layout/side-rail'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { useOpenMobileTasks } from '../../tasks/use-open-mobile-tasks'
import { noteHomeTouched } from '../../whats-new/use-launch-announcement'
import { WhatsNewSheet } from '../../whats-new/WhatsNewSheet'
import { lastVisitedHostId } from '../../worktree/navigation/last-visited-worktree-by-host'
import { splitTabBarAndMore, type HomeTabConfig } from './home-tab-order'
import type { HomeBarItemId, HomeTabId } from './home-tabs'
import { HomeMoreSheet } from './HomeMoreSheet'
import { HOME_RAIL_MIN_HEIGHT, MobileHomeTabBar, type HomeTabBadges } from './MobileHomeTabBar'

/** Home's tab bar, its More sheet, and what each destination opens. */
export function MobileHomeNavigation(props: {
  focused: boolean
  config: HomeTabConfig
  active: HomeTabId
  bottomInset: number
  badges: HomeTabBadges
  connectedHosts: HostProfile[]
  onSelect: (tab: HomeTabId) => void
}) {
  const { config, badges, connectedHosts, onSelect } = props
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const [moreOpen, setMoreOpen] = useState(false)
  const [whatsNewOpen, setWhatsNewOpen] = useState(false)
  const afterMore = useRef<{
    id: 'tasks' | 'settings' | 'artifacts' | 'whatsNew'
    hostIds: string
    offer: ArtifactOffer
  } | null>(null)
  const openTasks = useOpenMobileTasks()
  const tasksPicker = useConnectedHostPicker(connectedHosts)
  const artifactsInBar = useMemo(
    () =>
      splitTabBarAndMore(config, { showArtifacts: true }).barItems.includes('artifacts') &&
      !config.hidden.includes('artifacts'),
    [config]
  )
  const navigationRequest = useRef(0)
  // Asked before More opens, so the sheet opens at its full height; in the bar, the row needs no answer.
  const artifacts = useArtifactHosts(connectedHosts, props.focused && (moreOpen || !artifactsInBar))
  const currentOffer = useRef(artifacts.offer)
  useLayoutEffect(() => {
    currentOffer.current = artifacts.offer
  }, [artifacts.offer])
  const artifactPicker = useConnectedHostPicker(connectedHosts)
  const library = useArtifactLibraryFrame()
  const showArtifacts = artifactsInBar || artifacts.listed

  const showArtifactsLibrary = (offer: ArtifactOffer) => {
    const unavailable = () => {
      Alert.alert(
        t('home.more.artifactsNeedsComputer', 'Connect a computer with Artifacts to see them')
      )
    }
    if (!offer.allCurrent()) {
      Alert.alert(t('home.more.hostsChanged', 'Connected computers changed. Try again.'))
    } else if (offer.hosts.length === 0) {
      unavailable()
    } else {
      artifactPicker.pickHost((id) => {
        const host = offer.hosts.find((offered) => offered.id === id)
        if (host && offer.isCurrent(id)) {
          library.open(host)
        } else {
          unavailable()
        }
      }, offer.hosts)
    }
  }

  // Ignore a late reply after navigation or a connection change.
  const hostIds = useMemo(
    () => JSON.stringify(connectedHosts.map((host) => host.id)),
    [connectedHosts]
  )
  useLayoutEffect(
    () => () => {
      navigationRequest.current++
    },
    [props.focused, props.active, hostIds]
  )

  const open = (id: HomeBarItemId | 'settings' | 'whatsNew') => {
    // In a side strip the bar sits outside Home's own touches.
    noteHomeTouched()
    const request = ++navigationRequest.current
    if (id === 'settings') {
      router.push('/settings')
    } else if (id === 'whatsNew') {
      setWhatsNewOpen(true)
    } else if (id === 'tasks') {
      if (connectedHosts.length === 0) {
        Alert.alert(t('home.more.tasksNeedsComputer', 'Connect a computer to see its tasks'))
      } else {
        void lastVisitedHostId().then((lastId) => {
          if (request !== navigationRequest.current) {
            return
          }
          const last = connectedHosts.find((host) => host.id === lastId)
          tasksPicker.pickHost(openTasks, last ? [last] : connectedHosts)
        })
      }
    } else if (id === 'artifacts') {
      void artifacts.refresh().then((offer) => {
        if (request === navigationRequest.current) {
          showArtifactsLibrary(offer)
        }
      })
    } else {
      onSelect(id)
    }
  }

  const openFromMore = useCallback(
    (id: HomeBarItemId | 'settings' | 'whatsNew') => {
      if (id === 'settings' || id === 'whatsNew' || id === 'tasks' || id === 'artifacts') {
        // A picker, alert or screen follows, and iOS can't present it over the sheet.
        afterMore.current = { id, hostIds, offer: currentOffer.current }
      } else {
        onSelect(id)
      }
      setMoreOpen(false)
    },
    [onSelect, hostIds]
  )
  const closeMore = useCallback(() => setMoreOpen(false), [])
  const closeWhatsNew = useCallback(() => setWhatsNewOpen(false), [])

  const onRail = (useSideRailStrip()?.height ?? 0) >= HOME_RAIL_MIN_HEIGHT
  const [previewed, setPreviewed] = useState<HomeTabConfig | null>(null)
  const bar = (
    <MobileHomeTabBar
      config={(onRail ? previewed : null) ?? config}
      active={props.active}
      bottomInset={props.bottomInset}
      badges={badges}
      showArtifacts={showArtifacts}
      moreOpen={moreOpen}
      onSelect={open}
      onMore={() => {
        noteHomeTouched()
        navigationRequest.current++
        void artifacts.refresh()
        setMoreOpen(true)
      }}
      rail={onRail}
    />
  )
  // The app's one strip outlives its screens, so a covered Home gives it up; a page's leaves with the page.
  const shownOnRail = onRail && (props.focused || Platform.OS === 'web')

  return (
    <>
      {shownOnRail ? <SideRail>{bar}</SideRail> : null}
      {onRail ? <View style={{ height: props.bottomInset }} /> : bar}
      <HomeMoreSheet
        visible={moreOpen}
        config={config}
        active={props.active}
        bottomInset={props.bottomInset}
        badges={badges}
        showArtifacts={showArtifacts}
        onRailPreview={onRail ? setPreviewed : null}
        onOpen={openFromMore}
        onClose={closeMore}
        onAfterClose={() => {
          const next = afterMore.current
          afterMore.current = null
          setPreviewed(null)
          const usesComputers = next?.id === 'tasks' || next?.id === 'artifacts'
          if (usesComputers && next.hostIds !== hostIds) {
            Alert.alert(t('home.more.hostsChanged', 'Connected computers changed. Try again.'))
          } else if (next?.id === 'artifacts' && next.offer.hosts.length > 0) {
            showArtifactsLibrary(next.offer)
          } else if (next) {
            open(next.id)
          }
        }}
      />
      <WhatsNewSheet visible={whatsNewOpen} onClose={closeWhatsNew} onOpenTab={onSelect} />
      {library.frame}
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
