import { useEffect, useRef, useState, type RefObject } from 'react'
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  View,
  type HostInstance
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Plus, Search } from 'lucide-react-native'
import { agentStatusGroup, rowNeedsYou, type AgentListRow } from '../../agents/agent-list-rows'
import { SecondTapCover } from '../../components/bottom-drawer/second-tap-guard'
import { NavBarButton, NavBarButtonGroup } from '../../components/nav-bar/NavBarButton'
import { PullDownMenuPanel } from '../../components/nav-bar/PullDownMenuPanel'
import type { PullDownMenuPlacement } from '../../components/nav-bar/pull-down-menu-placement'
import { useFadePresence } from '../../components/motion/use-fade-presence'
import { MotionView } from '../../components/motion/css-transition'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SideRailButtonContext } from '../../layout/side-rail-button-size'
import { sideRailLayout, type SideRailStrip } from '../../layout/side-rail-strip'
import { RouteModal } from '../../navigation/route-modal'
import { useBackClaim } from '../../navigation/use-back-claim'
import { pressedStyle, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { SessionThreadRow } from './SessionThreadRow'
import { ThreadsIcon } from './ThreadsIcon'

const WIDTH = 366
const MAX_HEIGHT = 520
const EDGE = 12
/** The rest are on Home; more rows would only push "All threads" out of reach of a glance. */
const SHOWN = 20
const ORDER = ['needs-you', 'working', 'failed', 'done', 'idle'] as const

type Box = { x: number; y: number; width: number; height: number }

/** Those that wait on the user first, then working, failed and the rest, each in the list's own order. */
function shownThreads(threads: readonly AgentListRow[], openPaneKey: string | undefined) {
  const rank = (row: AgentListRow) => ORDER.indexOf(agentStatusGroup(row.dotState))
  const ordered = [...threads].sort((a, b) => rank(a) - rank(b))
  const isOpen = (row: AgentListRow) => row.entry.agent.paneKey === openPaneKey
  return ordered.filter((row, at) => at < SHOWN || isOpen(row))
}

/** This computer's threads, on glass that rises out of the strip's Threads button. */
export function SessionThreadsPanel({
  visible,
  strip,
  buttonRef,
  threads,
  emptyLine,
  openPaneKey,
  onOpen,
  onAll,
  onNew,
  onClose
}: {
  visible: boolean
  strip: SideRailStrip
  buttonRef: RefObject<HostInstance | null>
  threads: readonly AgentListRow[]
  /** Why there are none to show; null while they are being read. */
  emptyLine: string | null
  openPaneKey: string | undefined
  onOpen: (row: AgentListRow) => void
  onAll: () => void
  onNew: () => void
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const insets = useSafeAreaInsets()
  const panelRef = useRef<unknown>(null)
  const { mounted, motion } = useFadePresence(visible)
  const [button, setButton] = useState<Box | null>(null)
  const [height, setHeight] = useState(0)
  useEffect(() => {
    if (visible) {
      const size = sideRailLayout(strip).buttonSize
      buttonRef.current?.measureInWindow((x, y, width, height) =>
        // Its size at rest: it is still swollen from the press.
        setButton({
          x: x + (width - size) / 2,
          y: y + (height - size) / 2,
          width: size,
          height: size
        })
      )
    }
  }, [buttonRef, visible, strip])
  useBackClaim(
    visible
      ? () => {
          onClose()
          return true
        }
      : null
  )
  const onRight = strip.side === 'right'
  const window = strip.top + strip.height + strip.bottom
  const placement = (at: Box, pageWidth: number): PullDownMenuPlacement => {
    const width = Math.min(WIDTH, pageWidth - EDGE)
    const bottom = window - at.y - at.height
    return {
      left: onRight ? pageWidth - width : strip.width,
      width,
      covers: at,
      bottom,
      maxHeight: Math.min(MAX_HEIGHT, window - bottom - insets.top - EDGE)
    }
  }
  const [pageWidth, setPageWidth] = useState(0)
  const rows = shownThreads(threads, openPaneKey)
  const waiting = rows.filter(rowNeedsYou)
  const others = rows.filter((row) => !rowNeedsYou(row))
  const draw = (row: AgentListRow) => (
    <SessionThreadRow
      key={row.key}
      row={row}
      open={row.entry.agent.paneKey === openPaneKey}
      onPress={() => onOpen(row)}
    />
  )
  const close = t('components.pullDownMenu.close', 'Close menu')
  return (
    <RouteModal visible={mounted} transparent animationType="none" onRequestClose={onClose}>
      <MotionView ref={motion.ref} style={[styles.backdrop, motion.style]} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={close}
        style={styles.fill}
        disabled={!visible}
        onPress={onClose}
        onLayout={({ nativeEvent }) => {
          setPageWidth(nativeEvent.layout.width - strip.width)
          setHeight(nativeEvent.layout.height)
        }}
      />
      {button && pageWidth > 0 && height > 0 ? (
        <>
          <PullDownMenuPanel
            nodeRef={panelRef}
            anchorRef={buttonRef}
            visible={visible}
            placement={placement(button, pageWidth)}
            align={onRight ? 'end' : 'start'}
            role={null}
          >
            <View style={styles.clip}>
              <ScrollView style={styles.list} contentContainerStyle={styles.rows}>
                {rows.length === 0 ? (
                  <View style={styles.empty}>
                    {emptyLine === null ? (
                      <ActivityIndicator color={colors.textSecondary} />
                    ) : (
                      <Text style={styles.emptyText}>{emptyLine}</Text>
                    )}
                  </View>
                ) : null}
                {waiting.map(draw)}
                {waiting.length > 0 && others.length > 0 ? <View style={styles.divider} /> : null}
                {others.map(draw)}
              </ScrollView>
              <View style={styles.foot}>
                <Pressable
                  accessibilityRole="button"
                  onPress={onAll}
                  style={({ pressed }) => [styles.all, pressed && pressedStyle]}
                >
                  <Search size={18} color={colors.textSecondary} strokeWidth={2.2} />
                  <Text style={styles.allText} numberOfLines={1}>
                    {t('agentHistory.filterSheet.allSessions', 'All threads')}
                  </Text>
                </Pressable>
                <NavBarButtonGroup>
                  <NavBarButton
                    icon={Plus}
                    prominent
                    accessibilityLabel={t(
                      'home.search.newThreadOrWorkspace',
                      'New thread or workspace'
                    )}
                    onPress={onNew}
                  />
                </NavBarButtonGroup>
              </View>
            </View>
          </PullDownMenuPanel>
          {/* The same button, over the dimmed strip, where a second tap puts the panel away. */}
          <MotionView
            style={[{ position: 'absolute', left: button.x, top: button.y }, motion.style]}
          >
            <SideRailButtonContext value={{ size: button.width, gap: 0 }}>
              <NavBarButtonGroup rail>
                <NavBarButton icon={ThreadsIcon} accessibilityLabel={close} onPress={onClose} />
              </NavBarButtonGroup>
            </SideRailButtonContext>
          </MotionView>
          {visible ? <SecondTapCover button={button} /> : null}
        </>
      ) : null}
    </RouteModal>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  fill: { position: 'absolute', inset: 0 },
  backdrop: {
    position: 'absolute',
    inset: 0,
    backgroundColor: scheme === 'dark' ? 'rgba(0, 0, 0, 0.5)' : 'rgba(0, 0, 0, 0.2)'
  },
  clip: { flexShrink: 1, borderRadius: radii.menu, overflow: 'hidden' },
  list: { flexShrink: 1 },
  rows: { paddingTop: spacing.md, paddingBottom: spacing.xs },
  divider: {
    height: 1,
    marginVertical: spacing.xs,
    marginHorizontal: spacing.lg + spacing.xs,
    backgroundColor: colors.borderSubtle
  },
  empty: { minHeight: 96, alignItems: 'center', justifyContent: 'center' },
  emptyText: { ...type.rowSubtitle, color: colors.textSecondary },
  foot: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.sm },
  all: {
    flex: 1,
    minWidth: 0,
    height: 46,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill
  },
  allText: { ...type.rowTitle, flexShrink: 1, color: colors.textSecondary }
}))
