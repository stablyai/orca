import type { MobileSessionGroups } from '../mobile-session-groups'
import { useCallback, useEffect, useRef, useState, type WheelEvent } from 'react'
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type HostInstance,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance
} from 'react-native'
import { useHoldFoldingRows } from '../../components/bottom-drawer/second-tap-guard'
import { MotionView } from '../../components/motion/css-transition'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Plus } from 'lucide-react-native'
import { glassSurface } from '../../components/glass/glass-surface'
import { pressFeedbackStyle } from '../../components/controls/press-feedback'
import { DIM_FADE } from '../../components/motion/dim-fade'
import { StatusDot } from '../../components/feedback/StatusDot'
import { useNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { mobileNativeChatHoldsUnsent } from '../native-chat/composer/drafts/mobile-native-chat-unsent'
import type { MobileSessionTabSummary } from './mobile-session-tab-rows'
import { MobileSessionOtherWorkspaces } from './MobileSessionOtherWorkspaces'
import {
  MobileSessionSidebarPlaces,
  type MobileSessionSidebarPlacesController
} from './MobileSessionSidebarPlaces'
import { MobileSessionSidebarTabs } from './MobileSessionSidebarTabs'
import {
  useTabSummaries,
  type MobileSessionTabSummaryChannel
} from './use-mobile-session-tab-summaries'
import { keepReturnedFile } from './pending-session-selection'
import { SidebarFade } from './MobileSessionSidebarFade'
import {
  useMobileSessionKeepRunningOnClose,
  useMobileSessionTabStopConfirm,
  type MobileSessionTabStop
} from './MobileSessionTabStopConfirm'
import {
  computeSidebarRevealScrollY,
  isSidebarHeaderScrolled
} from './mobile-session-sidebar-scroll'
import type { MobileSessionSidebar as SidebarState } from './use-mobile-session-sidebar'

const PILL_HEIGHT = 48

export type MobileSessionSidebarController = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'workspace'
  | 'tabState'
  | 'selection'
  | 'tabSwitching'
  | 'closeActions'
  | 'presentation'
  | 'panelRoutes'
> &
  MobileSessionSidebarPlacesController

/** The sidebar's contents: the workspace, its places, its tabs (what needs you first), other workspaces. */
export function MobileSessionSidebar({
  controller,
  sidebar,
  summaries,
  place,
  connectionIssue
}: {
  controller: MobileSessionSidebarController
  sidebar: SidebarState
  /** The top bar's tab summaries, read here rather than built twice. */
  summaries: MobileSessionTabSummaryChannel
  /** The branch or project, or what's wrong with the connection. */
  place: string
  connectionIssue: boolean
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const tabs = useTabSummaries(summaries)
  // The sidebar's one clock: the Older fold and the other workspaces' times read it.
  const now = useNow(60_000)
  const { hostId, worktreeId } = controller.route
  const { worktreeName } = controller.workspace
  const { client, presentedConnState } = controller.connection
  const { activeSessionTabId } = controller.tabState
  const { switchSessionTab } = controller.tabSwitching
  const { handleCloseSessionTab } = controller.closeActions
  const { handleOpenNewTab, createTabBusy } = controller.panelRoutes
  const { statusDot } = controller.presentation
  const stopConfirm = useMobileSessionTabStopConfirm(
    handleCloseSessionTab,
    tabs,
    activeSessionTabId
  )
  const pick = (tab: MobileSessionTabSummary['tab']) => {
    const pending = controller.selection.pendingSelectionRef.current
    if (tab.id !== activeSessionTabId) {
      switchSessionTab(tab, { wakeWslDistro: true })
    } else if (
      (tab.type === 'terminal' || tab.type === 'agent-session') &&
      pending?.kind === 'tab' &&
      pending.tabId === tab.id &&
      pending.fallbackTabId
    ) {
      switchSessionTab(tab, { wakeWslDistro: true })
    } else {
      keepReturnedFile(controller.selection.pendingSelectionRef, tab.id)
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
  const keepsRunningOnClose = useMobileSessionKeepRunningOnClose(client, tabs)
  const holdsUnsent = useCallback(
    (tab: MobileSessionTabSummary['tab']) =>
      mobileNativeChatHoldsUnsent({ hostId, worktreeId }, tab.id),
    [hostId, worktreeId]
  )
  const onStopTabs = useCallback((stop: MobileSessionTabStop) => latest.current.ask(stop), [])
  const [rowsHeld, holdRows] = useHoldFoldingRows()
  const createDisabled = createTabBusy || presentedConnState !== 'connected'
  const pillBottom = insets.bottom + spacing.md
  const reduceMotion = useReduceMotion()
  // A late workspace name can wrap and shrink the list after its first layout.
  const scrollRef = useRef<ScrollViewInstance>(null)
  const contentRef = useRef<HostInstance>(null)
  const frame = useRef({ height: 0, covered: 0, offsetY: 0 })
  const scrolledRef = useRef(false)
  const [scrolled, setScrolled] = useState(false)
  const syncScrolled = useCallback((offsetY: number) => {
    frame.current.offsetY = offsetY
    const next = isSidebarHeaderScrolled(offsetY)
    if (next !== scrolledRef.current) {
      scrolledRef.current = next
      setScrolled(next)
    }
  }, [])
  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      syncScrolled(event.nativeEvent.contentOffset.y)
    },
    [syncScrolled]
  )
  frame.current.covered = pillBottom + PILL_HEIGHT + spacing.lg
  const currentRow = useRef<HostInstance | null>(null)
  const manuallyScrolled = useRef(false)
  const scrolling = useRef(false)
  const revealCurrent = useCallback(
    (row: HostInstance | null, retry = false) => {
      if (!retry) {
        if (currentRow.current === row) {
          return
        }
        currentRow.current = row
        manuallyScrolled.current = false
      }
      const canReveal = () =>
        row === currentRow.current && !manuallyScrolled.current && !scrolling.current
      if (row === null || frame.current.height <= 0 || !canReveal()) {
        return
      }
      // A frame later, so the folds above it have their heights.
      requestAnimationFrame(() => {
        const content = contentRef.current
        if (content === null || !canReveal()) {
          return
        }
        row.measureLayout(content, (_x, y, _width, height) => {
          const { height: viewport, covered, offsetY } = frame.current
          const targetY = computeSidebarRevealScrollY({
            rowY: y,
            rowHeight: height,
            viewportHeight: viewport,
            offsetY,
            coveredBottom: covered
          })
          if (targetY === null || !canReveal()) {
            return
          }
          scrollRef.current?.scrollTo({ y: targetY, animated: false })
          syncScrolled(targetY)
        })
      })
    },
    [syncScrolled]
  )
  // React Native Web forwards wheel events without starting a native drag.
  const onWheel = (event: WheelEvent) => {
    if (!event.ctrlKey && event.deltaY !== 0) {
      manuallyScrolled.current = true
    }
  }
  const finishScroll = () => {
    if (!scrolling.current) {
      return
    }
    scrolling.current = false
    // A different tab may have become current during the gesture.
    revealCurrent(currentRow.current, true)
  }
  return (
    <View style={[styles.panel, { paddingTop: insets.top }]}>
      <ScrollView
        style={[styles.header, scrolled && styles.headerScrolled]}
        contentContainerStyle={styles.headerContent}
        alwaysBounceVertical={false}
        scrollsToTop={false}
      >
        <Text style={styles.titleText} accessibilityRole="header">
          {worktreeName || t('session.header.terminalTitle', 'Terminal')}
        </Text>
        <View style={styles.placeRow}>
          {connectionIssue ? (
            <StatusDot state={statusDot.state} verdict={statusDot.verdict} />
          ) : null}
          <Text style={styles.placeText} numberOfLines={1}>
            {place}
          </Text>
        </View>
      </ScrollView>
      <ScrollView
        ref={scrollRef}
        {...(Platform.OS === 'web' ? { onWheel } : {})}
        onLayout={(event) => {
          const height = event.nativeEvent.layout.height
          const previous = frame.current.height
          frame.current.height = height
          const row = currentRow.current
          if (row && (previous === 0 || height < previous)) {
            revealCurrent(row, true)
          }
        }}
        onScrollBeginDrag={() => {
          scrolling.current = true
          manuallyScrolled.current = true
        }}
        onScrollEndDrag={finishScroll}
        onMomentumScrollBegin={() => {
          scrolling.current = true
        }}
        onMomentumScrollEnd={finishScroll}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        contentContainerStyle={[
          styles.content,
          {
            paddingBottom: pillBottom + PILL_HEIGHT + spacing.lg
          }
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View ref={contentRef} pointerEvents={rowsHeld ? 'none' : undefined}>
          <MobileSessionSidebarPlaces controller={controller} sidebar={sidebar} />
          <MobileSessionSidebarTabs
            activeSessionTabId={activeSessionTabId}
            handleCloseSessionTab={closeTab}
            tabs={tabs}
            now={now}
            frozen={!sidebar.docked}
            onPick={onPick}
            onStopTabs={onStopTabs}
            onRowClosing={holdRows}
            keepsRunningOnClose={keepsRunningOnClose}
            holdsUnsent={holdsUnsent}
            currentRowRef={revealCurrent}
          />
          <MobileSessionOtherWorkspaces
            hostId={hostId}
            worktreeId={worktreeId}
            now={now}
            sidebar={sidebar}
          />
        </View>
      </ScrollView>
      <SidebarFade height={pillBottom + PILL_HEIGHT + spacing.xl} />
      <Pressable
        style={[styles.pillAnchor, { bottom: pillBottom }]}
        disabled={createDisabled}
        onPress={() => {
          // The New tab sheet covers everything; the new tab opens onto the session, not the sidebar.
          if (!sidebar.docked) {
            sidebar.close()
          }
          handleOpenNewTab()
        }}
        accessibilityRole="button"
        accessibilityState={{ disabled: createDisabled }}
      >
        {({ pressed }) => (
          <MotionView
            style={[
              styles.pill,
              pressFeedbackStyle('glass', pressed, {
                fill: colors.translucentFill,
                reduceMotion
              }),
              createDisabled && styles.pillDisabled
            ]}
          >
            <Plus size={20} color={colors.textPrimary} strokeWidth={2} />
            <Text style={styles.pillText}>{t('session.sheets.newTab', 'New tab')}</Text>
          </MotionView>
        )}
      </Pressable>
      {stopConfirm.confirm}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  panel: {
    flex: 1,
    backgroundColor: scheme === 'dark' ? colors.bgPanel : colors.bgRaised
  },
  // Row fills run 8 pt in from the panel's left and 4 from its right, so marks sit 20 pt in.
  content: { paddingLeft: spacing.sm, paddingRight: spacing.xs },
  // A drawer's title, not a page's: 18 pt on the 20 pt rail, with a hairline only once scrolled.
  header: {
    flexGrow: 0,
    flexShrink: 0,
    maxHeight: '40%',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'transparent'
  },
  headerContent: {
    paddingTop: spacing.md,
    paddingLeft: spacing.sm + spacing.md,
    paddingRight: spacing.xs + spacing.sm,
    paddingBottom: spacing.sm,
    gap: spacing.xxs
  },
  headerScrolled: { borderBottomColor: colors.separator },
  titleText: { ...type.detailTitle, color: colors.textPrimary },
  placeRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xsm, minWidth: 0 },
  placeText: { fontSize: 13, lineHeight: 18, flexShrink: 1, color: colors.textMuted },
  pillAnchor: { position: 'absolute', right: spacing.lg },
  // Home's create button, as a labelled pill.
  pill: {
    height: PILL_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.lg,
    paddingRight: spacing.lgx,
    borderRadius: radii.pill,
    ...glassSurface('control', scheme, {
      backgroundColor: colors.sheetGroup,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.composerBorder
    })
  },
  pillDisabled: { opacity: feedback.disabledOpacity, ...DIM_FADE },
  pillText: { ...type.button, color: colors.textPrimary }
}))
