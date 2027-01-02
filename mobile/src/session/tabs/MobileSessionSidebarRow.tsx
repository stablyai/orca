import { useRef, type ReactNode } from 'react'
import { Pressable, Text, View, type HostInstance } from 'react-native'
import { ReadFirst } from '../../components/bottom-drawer/ReadFirst'
import { MotionView } from '../../components/motion/css-transition'
import { ChevronRight, X } from 'lucide-react-native'
import { pressFeedbackStyle } from '../../components/controls/press-feedback'
import { TailClippedText } from '../../components/list/TailClippedText'
import { AgentStateDot } from '../../agents/presentation/AgentStateDot'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { isPathTitle, type MobileSessionTabRow } from './mobile-session-tab-rows'

/** A sidebar row: tap to go there; × (when given) closes it, › marks a page it opens. The open tab keeps the pressed fill. */
export function SidebarRow({
  accessibilityLabel,
  current = false,
  pane = false,
  closeLabel,
  opensPage = false,
  onPress,
  onClose,
  onCurrentLayout,
  children
}: {
  accessibilityLabel: string
  current?: boolean
  /** A split's pane, indented under its tab. */
  pane?: boolean
  closeLabel?: string
  opensPage?: boolean
  onPress: () => void
  onClose?: () => void
  /** Told where the current row is once it has laid out, so the list can show it. */
  onCurrentLayout?: (row: HostInstance) => void
  children: ReactNode
}) {
  const colors = useMobileColors()
  const reduceMotion = useReduceMotion()
  const sidebarRowStyles = useThemedStyles(sidebarRowStylesSheet)
  const rowRef = useRef<HostInstance>(null)
  const closeIcon = <X size={13} color={colors.textMuted} strokeWidth={2.2} />
  return (
    <Pressable
      ref={rowRef}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: current }}
      onPress={onPress}
      onLayout={
        current && onCurrentLayout
          ? () => {
              if (rowRef.current) {
                onCurrentLayout(rowRef.current)
              }
            }
          : undefined
      }
    >
      {({ pressed }) => (
        <MotionView
          style={[
            sidebarRowStyles.row,
            pane && sidebarRowStyles.paneRow,
            pressFeedbackStyle('row', pressed || current, {
              fill: colors.translucentFill,
              reduceMotion
            })
          ]}
        >
          {children}
          {onClose ? (
            // Another row's comes under the finger when a tab closes on the computer.
            <ReadFirst>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={closeLabel}
                style={({ pressed: closePressed }) => [
                  sidebarRowStyles.close,
                  closePressed && sidebarRowStyles.closePressed
                ]}
                onPress={(event) => {
                  event.stopPropagation()
                  onClose()
                }}
              >
                {closeIcon}
              </Pressable>
            </ReadFirst>
          ) : opensPage ? (
            <View style={sidebarRowStyles.close}>
              <ChevronRight size={15} color={colors.textMuted} strokeWidth={2.2} />
            </View>
          ) : null}
        </MotionView>
      )}
    </Pressable>
  )
}

/** The tab's mark with its agent's state on the corner, ringed in the sidebar's ground. */
export function SidebarRowMark({
  mark,
  state
}: {
  mark: ReactNode
  state: MobileSessionTabRow['dotState']
}) {
  const sidebarRowStyles = useThemedStyles(sidebarRowStylesSheet)
  const dot = state && state !== 'idle' ? state : undefined
  return (
    <View style={sidebarRowStyles.mark}>
      {mark}
      {dot ? (
        <View style={sidebarRowStyles.markBadge}>
          <AgentStateDot state={dot} decorative />
        </View>
      ) : null}
    </View>
  )
}

/** The title, bold while unread, and an optional detail line. */
export function SidebarRowText({
  title,
  unread,
  wrapTitle = false,
  children
}: {
  title: ReactNode
  unread: boolean
  wrapTitle?: boolean
  children?: ReactNode
}) {
  const sidebarRowStyles = useThemedStyles(sidebarRowStylesSheet)
  const titleStyle = [sidebarRowStyles.title, unread && sidebarRowStyles.titleUnread]
  return (
    <View style={sidebarRowStyles.text}>
      {typeof title === 'string' && isPathTitle(title) ? (
        <TailClippedText style={titleStyle}>{title}</TailClippedText>
      ) : (
        <Text style={titleStyle} numberOfLines={wrapTitle ? 2 : 1}>
          {title}
        </Text>
      )}
      {children}
    </View>
  )
}

/**
 * A waiting agent's ask: its lead ("Allow Bash?") and what it wants. The mark already says it needs
 * you, so a bare state ("Waiting for input") is not drawn; "Needs you" stands in only for an empty line.
 */
export function SidebarRowAsk({
  row
}: {
  row: Pick<MobileSessionTabRow, 'stateWord' | 'askWord' | 'content' | 'dotState'>
}) {
  const sidebarRowStyles = useThemedStyles(sidebarRowStylesSheet)
  const t = useMobileTranslation()
  if (!row.stateWord && !row.content) {
    return null
  }
  const failed = row.dotState === 'failed'
  const lead = failed
    ? row.stateWord
    : row.askWord || (row.content ? '' : t('session.sidebar.needsYou', 'Needs you'))
  return (
    <Text style={sidebarRowStyles.detail} numberOfLines={1}>
      {lead ? (
        <Text style={failed ? sidebarRowStyles.failed : sidebarRowStyles.ask}>{lead}</Text>
      ) : null}
      {lead && row.content ? ' ' : ''}
      {row.content}
    </Text>
  )
}

/** A section's label: small and semibold so it reads as a divider, not a row; its count lighter beside it, its action at the end. */
export function SidebarLabel({
  title,
  count,
  action
}: {
  title: string
  count?: number
  action?: ReactNode
}) {
  const sidebarRowStyles = useThemedStyles(sidebarRowStylesSheet)
  return (
    <View style={sidebarRowStyles.label}>
      <Text style={sidebarRowStyles.labelText} numberOfLines={1}>
        {title}
      </Text>
      {count ? <Text style={sidebarRowStyles.labelCount}>{count}</Text> : null}
      {action}
    </View>
  )
}

const ROW_RADIUS = radii.control
export const SIDEBAR_MARK_SIZE = 20

export const sidebarRowStylesSheet = themedStyleSheet((colors, scheme) => {
  const ground = scheme === 'dark' ? colors.bgPanel : colors.bgRaised
  return {
    row: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      paddingLeft: spacing.md,
      // Single-line rows keep the 44 pt target. Wrapped titles and asks grow naturally.
      paddingVertical: 10,
      borderRadius: ROW_RADIUS
    },
    // Indented under its tab's mark, so the corner arrow points into the split.
    paneRow: {
      minHeight: 40,
      paddingVertical: spacing.xs,
      paddingLeft: spacing.md + SIDEBAR_MARK_SIZE + spacing.md
    },
    // 44 tall; its glyph sits 22 pt from the panel's edge, as the mock's does.
    close: {
      width: 44,
      height: 44,
      marginVertical: -10,
      marginRight: -spacing.xs,
      borderRadius: radii.pill,
      alignItems: 'center',
      justifyContent: 'center'
    },
    closePressed: { backgroundColor: colors.translucentFill },
    mark: {
      width: SIDEBAR_MARK_SIZE,
      height: SIDEBAR_MARK_SIZE,
      alignItems: 'center',
      justifyContent: 'center'
    },
    markBadge: {
      position: 'absolute',
      right: -5,
      bottom: -4,
      padding: 2,
      borderRadius: radii.pill,
      backgroundColor: ground
    },
    // Sidebar type has three steps only: 13 pt semibold labels, rowTitle rows, 13 pt secondary text.
    // Fixed at 13 so a label always sits clearly under the rows, whatever rowTitle is.
    label: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xsm,
      paddingLeft: spacing.md,
      paddingTop: spacing.lg + spacing.xs,
      paddingBottom: spacing.xs
    },
    labelText: {
      flexShrink: 1,
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '600',
      color: colors.textMuted
    },
    labelCount: { fontSize: 13, lineHeight: 18, fontWeight: '400', color: colors.textMuted },
    text: { flex: 1, minWidth: 0 },
    // Every row title, place, tab or workspace, at one regular weight; only unread steps up.
    title: { ...type.rowTitle, fontWeight: '400', color: colors.textPrimary },
    titleUnread: { fontWeight: '600' },
    detail: { fontSize: 13, lineHeight: 18, fontWeight: '400', color: colors.textSecondary },
    // A secondary action in the list ("3 older"): small text on the title rail.
    quietAction: {
      minHeight: 36,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      paddingLeft: spacing.md + SIDEBAR_MARK_SIZE + spacing.md,
      borderRadius: ROW_RADIUS
    },
    quietActionText: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '500',
      color: colors.textSecondary
    },
    // Trailing meta such as "2m", on the row's right edge.
    trailingMeta: { ...type.meta, fontSize: 13, color: colors.textMuted },
    ask: { fontWeight: '600', color: colors.agentQuestionText },
    failed: { fontWeight: '600', color: colors.statusRed }
  }
})
