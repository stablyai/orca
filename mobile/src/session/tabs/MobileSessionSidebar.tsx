import { useCallback, useEffect, useRef } from 'react'
import type { HostInstance, ScrollViewInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Plus } from 'lucide-react-native'
import { StatusDot } from '../../components/feedback/StatusDot'
import { useNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerSelection } from '../../platform/haptics/haptics'
import { Button } from '../../ui/components/Button'
import { Text } from '../../ui/components/Text'
import { ScrollView, View } from '../../ui/primitives'
import { controlHeights } from '../../ui/theme/tokens'
import { useSidebarGround } from './MobileSessionSidebarRow'
import type { MobileSessionController } from '../use-mobile-session-controller'
import type { MobileSessionTabSummary } from './mobile-session-tab-rows'
import { MobileSessionOtherWorkspaces } from './MobileSessionOtherWorkspaces'
import { MobileSessionSidebarPlaces } from './MobileSessionSidebarPlaces'
import { MobileSessionSidebarTabs } from './MobileSessionSidebarTabs'
import {
  useTabSummaries,
  type MobileSessionTabSummaryChannel
} from './use-mobile-session-tab-summaries'
import { SidebarFade } from './MobileSessionSidebarFade'
import {
  useMobileSessionTabStopConfirm,
  type MobileSessionTabStop
} from './MobileSessionTabStopConfirm'
import type { MobileSessionSidebar as SidebarState } from './use-mobile-session-sidebar'

// The New tab button: Paper's default 44 control.
const PILL_HEIGHT = controlHeights.default
const GAP = 12
const SECTION_GAP = 16

/** The sidebar's contents: the workspace, its places, its tabs (what needs you first), other workspaces. */
export function MobileSessionSidebar({
  controller,
  sidebar,
  summaries,
  place,
  connectionIssue
}: {
  controller: MobileSessionController
  sidebar: SidebarState
  /** The top bar's tab summaries, read here rather than built twice. */
  summaries: MobileSessionTabSummaryChannel
  /** The branch or project, or what's wrong with the connection. */
  place: string
  connectionIssue: boolean
}) {
  const ground = useSidebarGround()
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const tabs = useTabSummaries(summaries)
  // The sidebar's one clock: the Older fold and the other workspaces' times read it.
  const now = useNow(60_000)
  const {
    hostId,
    worktreeId,
    worktreeName,
    activeSessionTabId,
    switchSessionTab,
    handleCloseSessionTab,
    handleOpenNewTab,
    createTabBusy,
    connState,
    statusDot
  } = controller
  const stopConfirm = useMobileSessionTabStopConfirm(
    handleCloseSessionTab,
    tabs,
    activeSessionTabId
  )
  const pick = (tab: MobileSessionTabSummary['tab']) => {
    if (tab.id !== activeSessionTabId) {
      // The one tab switch that buzzes: the user picked it. Landing tabs, splits and links stay quiet.
      triggerSelection()
      switchSessionTab(tab)
    }
    if (!sidebar.docked) {
      sidebar.close()
    }
  }
  // Stable for the memoized tab list; each call runs this render's handlers.
  const latest = useRef({ pick, ask: stopConfirm.ask, close: handleCloseSessionTab })
  useEffect(() => {
    latest.current = { pick, ask: stopConfirm.ask, close: handleCloseSessionTab }
  })
  const onPick = useCallback((tab: MobileSessionTabSummary['tab']) => latest.current.pick(tab), [])
  const closeTab = useCallback<typeof handleCloseSessionTab>(
    (tab, closingTogether) => latest.current.close(tab, closingTogether),
    []
  )
  const onStopTabs = useCallback((stop: MobileSessionTabStop) => latest.current.ask(stop), [])
  const createDisabled = createTabBusy || connState !== 'connected'
  const pillBottom = insets.bottom + GAP
  // Opening on a long list shows the current tab: scrolled to a third of the way down, once.
  const scrollRef = useRef<ScrollViewInstance>(null)
  const contentRef = useRef<HostInstance>(null)
  const frame = useRef({ height: 0, top: 0, covered: 0 })
  frame.current.top = insets.top + GAP
  frame.current.covered = pillBottom + PILL_HEIGHT + SECTION_GAP
  const revealed = useRef(false)
  const revealCurrent = useCallback((row: HostInstance) => {
    if (revealed.current) {
      return
    }
    revealed.current = true
    // A frame later, so the folds above it have their heights.
    requestAnimationFrame(() => {
      const content = contentRef.current
      if (content === null) {
        return
      }
      row.measureLayout(content, (_x, y, _width, height) => {
        const { height: viewport, top, covered } = frame.current
        const rowTop = top + y
        if (viewport === 0 || rowTop + height <= viewport - covered) {
          return
        }
        scrollRef.current?.scrollTo({ y: Math.max(0, rowTop - viewport / 3), animated: false })
      })
    })
  }, [])
  return (
    <View className="flex-1" style={{ backgroundColor: ground }}>
      <ScrollView
        ref={scrollRef}
        onLayout={(event) => {
          frame.current.height = event.nativeEvent.layout.height
        }}
        // Row fills run 8 pt in from the panel's left and 4 from its right, so marks sit 20 pt in.
        contentContainerClassName="pr-1 pl-2"
        contentContainerStyle={{
          paddingTop: insets.top + GAP,
          paddingBottom: pillBottom + PILL_HEIGHT + SECTION_GAP
        }}
        showsVerticalScrollIndicator={false}
      >
        <View ref={contentRef}>
          {/* A drawer's title, not a page's, with the repository under it. */}
          <View className="gap-0.5 pr-2 pl-3">
            <Text variant="title" numberOfLines={2} accessibilityRole="header">
              {worktreeName || t('session.header.terminalTitle', 'Terminal')}
            </Text>
            <View className="min-w-0 flex-row items-center gap-1.5">
              {connectionIssue ? (
                <StatusDot state={statusDot.state} verdict={statusDot.verdict} />
              ) : null}
              <Text variant="subhead" tone="muted" numberOfLines={1} className="shrink">
                {place}
              </Text>
            </View>
          </View>
          <MobileSessionSidebarPlaces controller={controller} sidebar={sidebar} />
          <MobileSessionSidebarTabs
            activeSessionTabId={activeSessionTabId}
            handleCloseSessionTab={closeTab}
            tabs={tabs}
            now={now}
            frozen={!sidebar.docked}
            onPick={onPick}
            onStopTabs={onStopTabs}
            onCurrentLayout={revealCurrent}
          />
          <MobileSessionOtherWorkspaces
            hostId={hostId}
            worktreeId={worktreeId}
            now={now}
            sidebar={sidebar}
          />
        </View>
      </ScrollView>
      <SidebarFade height={pillBottom + PILL_HEIGHT + 24} />
      {/* The sidebar's one create action: Paper's primary button. */}
      <View className="absolute right-4" style={{ bottom: pillBottom }}>
        <Button
          label={t('session.sheets.newTab', 'New tab')}
          icon={Plus}
          disabled={createDisabled}
          onPress={() => {
            // The New tab sheet covers everything; the new tab opens onto the session, not the sidebar.
            if (!sidebar.docked) {
              sidebar.close()
            }
            handleOpenNewTab()
          }}
        />
      </View>
      {stopConfirm.confirm}
    </View>
  )
}
