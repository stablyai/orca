import { Settings } from 'lucide-react-native'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Animated as ScrollAnimated, RefreshControl } from 'react-native'
import Animated, {
  FadeIn,
  ReduceMotion,
  withTiming,
  type LayoutAnimationsValues
} from 'react-native-reanimated'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import type { CloudWorkspace } from '../../cloud/cloud-control-plane-client'
import { cloudDeviceLabel } from '../../cloud/cloud-device-label'
import { useCloudHostIds } from '../../cloud/use-cloud-host-ids'
import { useCloudEnrollment } from '../../cloud/use-cloud-workspaces'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { AgentListRowHandlers } from '../../agents/MobileAgentListRows'
import type { HostCatalogEntry } from '../../host-catalog/host-profile'
import { MobileHomeAppUpdateCard } from '../MobileHomeAppUpdateCard'
import { MobileHomeCloudSection } from '../MobileHomeCloudSection'
import { homeFeedLayout } from '../home-feed-layout'
import { MobileHomeEmptyState } from '../MobileHomeEmptyState'
import { MobileHomeHostList } from '../MobileHomeHostList'
import { MobileHomeAppMoveBanner } from '../MobileHomeAppMoveBanner'
import { MobileHomeActiveAgents } from '../MobileHomeActiveAgents'
import { MobileHomeBots } from '../MobileHomeBots'
import type { HomeBotRow } from '../bots/home-bot-rows'
import { MobileHomeTasksSection } from '../MobileHomeTasksSection'
import type { MobileHomeData } from '../use-mobile-home-data'
import { HOME_EASE_OUT } from './home-tabs'
import {
  MobileHomeTabHeader,
  MobileHomeTabTitle,
  useMobileHomeTabTitle
} from './MobileHomeTabHeader'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** Home's first tab: bots, agents that need you or are working, the computers, and Tasks. */
export function MobileHomeFeedTab(props: {
  data: MobileHomeData
  bottomInset: number
  agentHandlers: AgentListRowHandlers
  onSeeAllAgents: () => void
  onOpenBot: (row: HomeBotRow) => void
  onSeeAllBots: () => void
  onOpenHost: (host: HostCatalogEntry) => void
  onOpenHostActions: (host: HostCatalogEntry) => void
  onPairDesktop: () => void
  onPastePairingCode: (code: string) => void
  onOpenTasks: (hostId: string) => void
  onOpenCloudWorkspace: (workspace: CloudWorkspace) => void
  onNewCloudWorkspace: () => void
  onManageCloudAccess: () => void
  onOpenSettings: () => void
  /** Feed is the shown tab. */
  active: boolean
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { data } = props
  const [refreshing, setRefreshing] = useState(false)
  const animate = useFeedMotion(props.active)
  // Pull to refresh needs the fold settled after the scroll, not snapped.
  const tabTitle = useMobileHomeTabTitle({ refreshable: true })
  const title = t('home.tabs.feed', 'Feed')
  const enrollment = useCloudEnrollment()
  const cloudHostIds = useCloudHostIds(enrollment)
  // Cloud VMs are paired hosts too, but they belong in Cloud, not under Desktops.
  const desktopCatalog = useMemo(
    () => data.sortedHostCatalog.filter((host) => !cloudHostIds.has(host.id)),
    [data.sortedHostCatalog, cloudHostIds]
  )
  const enrollDesktop = useMemo(() => {
    const host = data.connectedHosts.find((entry) => !cloudHostIds.has(entry.id))
    const client = host
      ? data.allClients.find((entry) => entry.hostId === host.id)?.client
      : undefined
    return host && client ? { name: host.personalName ?? host.name, client } : null
  }, [data.connectedHosts, data.allClients, cloudHostIds])
  // Settings lives here only, so it shows on every Feed state, pairing and loading included.
  const header = (
    <MobileHomeTabHeader
      title={title}
      tabTitle={tabTitle}
      trailing={
        <NavBarButton
          icon={Settings}
          accessibilityLabel={t('common.settings', 'Settings')}
          onPress={props.onOpenSettings}
        />
      }
    />
  )
  const pageTitle = <MobileHomeTabTitle title={title} tabTitle={tabTitle} />
  // Keychain reads can outlast the splash; show the title instead of a blank frame.
  // An Orca Cloud-enrolled phone keeps Feed (its Cloud section) with no desktop paired.
  const layout = homeFeedLayout({
    hostCatalogLoaded: data.homeListsReady,
    hostCount: data.hostCatalog.length,
    enrollment
  })
  if (layout === 'loading') {
    return (
      <>
        {header}
        {pageTitle}
      </>
    )
  }
  if (layout === 'pair-desktop') {
    return (
      <>
        {header}
        {pageTitle}
        <MobileHomeEmptyState
          contentMaxWidth={contentMaxWidth}
          isWideLayout={isWideLayout}
          onScanCode={props.onPairDesktop}
          onPasteCode={props.onPastePairingCode}
        />
      </>
    )
  }
  // Pull to refresh reads every connected computer's agents and workspaces again.
  const refresh = () => {
    setRefreshing(true)
    void data.refreshAgents().finally(() => setRefreshing(false))
  }
  const hasBots = data.bots.rows.length > 0
  const hasActiveAgents = data.activeAgents.length > 0 || data.activeRowsExpected > 0
  return (
    <>
      {header}
      <ScrollAnimated.ScrollView
        {...tabTitle.scrollProps}
        contentContainerStyle={[
          { paddingBottom: props.bottomInset },
          isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={refresh}
            tintColor={colors.textSecondary}
            colors={[colors.textSecondary]}
          />
        }
      >
        {pageTitle}
        <FeedMotionContext value={animate}>
          <FeedSection>
            <MobileHomeAppMoveBanner />
          </FeedSection>
          {hasBots ? (
            <FeedSection>
              <MobileHomeBots
                rows={data.bots.rows}
                onOpen={props.onOpenBot}
                onSeeAll={props.onSeeAllBots}
              />
            </FeedSection>
          ) : null}
          {hasActiveAgents ? (
            <FeedSection>
              <MobileHomeActiveAgents
                rows={data.activeAgents}
                expected={data.activeRowsExpected}
                hosts={data.sortedHosts}
                now={data.agentList.now}
                handlers={props.agentHandlers}
                first={!hasBots}
                onSeeAll={props.onSeeAllAgents}
              />
            </FeedSection>
          ) : null}
          <FeedSection>
            <MobileHomeHostList
              autoConnectHostIds={data.autoConnectHostIds}
              first={!hasBots && !hasActiveAgents}
              hostAttempts={data.hostAttempts}
              hostLastConnected={data.hostLastConnected}
              hostConnections={data.hostConnections}
              hosts={desktopCatalog}
              hostStates={data.hostStates}
              needsYouByHost={data.needsYouByHost}
              worktreeInfo={data.worktreeInfo}
              onOpen={props.onOpenHost}
              onOpenActions={props.onOpenHostActions}
              onPairDesktop={props.onPairDesktop}
            />
            <MobileHomeCloudSection
              enrollment={enrollment}
              enrollDesktop={enrollDesktop}
              deviceLabel={cloudDeviceLabel()}
              onOpenWorkspace={props.onOpenCloudWorkspace}
              onNewWorkspace={props.onNewCloudWorkspace}
              onManageAccess={props.onManageCloudAccess}
            />
            <MobileHomeTasksSection
              connectedHosts={data.connectedHosts}
              onOpen={props.onOpenTasks}
            />
            <MobileHomeAppUpdateCard />
          </FeedSection>
        </FeedMotionContext>
      </ScrollAnimated.ScrollView>
    </>
  )
}

const SECTION_MOVE_MS = 220

// LinearTransition's glide, written out: the native bundle leaves Reanimated's transition presets out.
function sectionLayout(values: LayoutAnimationsValues) {
  'worklet'
  const timing = { duration: SECTION_MOVE_MS, easing: HOME_EASE_OUT }
  return {
    initialValues: { originY: values.currentOriginY, height: values.currentHeight },
    animations: {
      originY: withTiming(values.targetOriginY, timing),
      height: withTiming(values.targetHeight, timing)
    }
  }
}
// Reduce Motion keeps this fade (the glide is what it drops), so Reanimated mustn't skip it.
const SECTION_ENTERING = FadeIn.duration(180).easing(HOME_EASE_OUT).reduceMotion(ReduceMotion.Never)

/** Whether Feed's sections animate: only while Feed is the shown tab, from its second frame. */
const FeedMotionContext = createContext(false)

/**
 * Hidden tabs are display none, which removes their native views, and Reanimated reads that as an
 * unmount: animating then would fade ghosts over the next tab and drop the glide. So sections animate
 * only while Feed shows, starting a frame after it does, so coming back (or first opening) never
 * replays an entrance.
 */
function useFeedMotion(active: boolean): boolean {
  const [animate, setAnimate] = useState(false)
  useEffect(() => {
    if (!active) {
      setAnimate(false)
      return undefined
    }
    const frame = requestAnimationFrame(() => setAnimate(true))
    return () => cancelAnimationFrame(frame)
  }, [active])
  return active && animate
}

/** A Feed section that fades in as agents start, while the ones below glide to their place; one
 *  that goes simply leaves, as an exit animation would outlive a tab switch. */
function FeedSection({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(stylesSheet)
  const animate = useContext(FeedMotionContext)
  // Reduce Motion: the fade stays; nothing slides.
  const reduceMotion = useReduceMotion()
  return (
    <Animated.View
      style={styles.content}
      entering={animate ? SECTION_ENTERING : undefined}
      layout={animate && !reduceMotion ? sectionLayout : undefined}
    >
      {children}
    </Animated.View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.lg }
}))
