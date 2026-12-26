import { useRef, useState, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Check, ChevronRight, Clock, MessageCircleQuestion, X } from 'lucide-react-native'
import { WorkingRing } from '../../../../agents/presentation/AgentStateDot'
import {
  workerActivityBadgeLabel,
  type WorkerActivityBadge
} from '../../../../../../src/shared/orchestration/workers/worker-activity-badge'
import { radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatEventSheet } from './MobileNativeChatEventSheet'
import { useMobileNativeChatMessageTimeLabel } from './MobileNativeChatMessageTime'
import {
  PREVIEW_MAX_SCALE,
  chatMetaType,
  chatRowType,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT,
  TRANSCRIPT_CHEVRON_SIZE,
  TURN_LINE_HEIGHT
} from './mobile-native-chat-message-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

/** A row's glyph, centred in the transcript's icon column. */
export const EVENT_GLYPH_SIZE = 16
const ICON = EVENT_GLYPH_SIZE
const BADGE_SPINNER_SIZE = 7

export type MobileNativeChatEventBadge = WorkerActivityBadge | 'running' | 'failed' | 'passed'

/** The row's mark with its state in a badge at the bottom right: a spinner while it runs, a red ✕ when it failed, a green ✓ when it passed. */
export function MobileNativeChatEventIcon({
  children,
  badge,
  staticWorkingBadge = false,
  top = false
}: {
  children: ReactNode
  badge?: MobileNativeChatEventBadge | 'waiting' | null
  staticWorkingBadge?: boolean
  /** At the top right, where a count badge holds the bottom. */
  top?: boolean
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  return (
    <View style={styles.mark}>
      {children}
      {badge ? (
        <View
          style={[styles.badge, top && styles.badgeTop]}
          testID={`event-badge-${badge}`}
          aria-hidden
        >
          {badge === 'running' || badge === 'working' ? (
            staticWorkingBadge ? (
              <View style={styles.workingDot} />
            ) : (
              <WorkingRing size={BADGE_SPINNER_SIZE} />
            )
          ) : badge === 'idle' ? (
            <View style={styles.idle} />
          ) : badge === 'coordinator' ? (
            <MessageCircleQuestion size={8} color={colors.textMuted} strokeWidth={2} />
          ) : badge === 'waiting' ? (
            <Clock size={8} color={colors.textMuted} strokeWidth={2} />
          ) : badge === 'passed' ? (
            <View style={styles.passed}>
              <Check size={6} color={colors.bgBase} strokeWidth={4} />
            </View>
          ) : (
            <View style={styles.failed}>
              <X size={6} color={colors.bgBase} strokeWidth={4} />
            </View>
          )}
        </View>
      ) : null}
    </View>
  )
}

/**
 * One status line in a phone chat: icon · words · preview · action, then its value or time and the
 * chevron at the row's end, all always shown (nothing hovers on a phone). With details the whole row
 * is the button that opens them in a sheet; the action sits above that button as its own.
 */
export function MobileNativeChatEventRow({
  icon,
  badge,
  staticWorkingBadge = false,
  children,
  preview,
  label,
  action,
  timestamp,
  value,
  valueTone,
  details,
  onOpen,
  sheetTitle,
  sheetSubtitle,
  fontScale,
  onLongPress,
  wordsLines = 1,
  subtitle,
  testID
}: {
  /** None starts the words at the row's edge; the row then says its state in `value`. */
  icon?: ReactNode
  /** Its state on the mark; VoiceOver hears it with the row's words. */
  badge?: MobileNativeChatEventBadge | null
  /** Render a static amber dot instead of a spinner for running/working badges. */
  staticWorkingBadge?: boolean
  /** The row's words: the name, then the rest muted. */
  children: ReactNode | ((open: boolean) => ReactNode)
  /** Muted words after the name, cut first; large text moves them into the details; given whether the details are open. */
  preview?: string | null | ((open: boolean) => string | null)
  /** The words as plain text: the row button's name, with the time. */
  label: string
  /** Right after the words, such as an open button. */
  action?: ReactNode
  timestamp?: number | null
  /** Its state or running time in the row's right column, in place of a time. */
  value?: ReactNode
  valueTone?: 'failed' | 'attention'
  /** What the row opens, in a sheet; given `close`, which shuts it and then runs `after`. */
  details?: ReactNode | ((close: (after?: () => void) => void) => ReactNode)
  /** Opens the row's details somewhere else instead of its own sheet. */
  onOpen?: () => void
  /** The details sheet's title; the row's label by default. */
  sheetTitle?: string
  sheetSubtitle?: string
  /** Kept for callers that still name one; details open in a sheet, so nothing is remembered. */
  disclosureKey?: string
  fontScale: number
  onLongPress?: () => void
  /** Lines the words may take; 0 lets a summary whose facts must all show wrap freely. */
  wordsLines?: number
  /** A second line under the words, always shown; the action then sits at the row's end. */
  subtitle?: ReactNode
  testID?: string
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const state =
    badge === 'running'
      ? t('chat.eventRow.running', 'Running')
      : badge === 'failed'
        ? t('chat.eventRow.failed', 'Failed')
        : badge === 'passed'
          ? null
          : badge
            ? workerActivityBadgeLabel(badge, t)
            : null
  const [open, setOpen] = useState(false)
  // What runs once the sheet is gone, such as opening a worker's chat in its place.
  const afterClose = useRef<(() => void) | null>(null)
  const close = (after?: () => void) => {
    afterClose.current = after ?? null
    setOpen(false)
  }
  const time = useMobileNativeChatMessageTimeLabel(timestamp, true)
  const previewWords = typeof preview === 'function' ? preview(open) : preview
  const large = fontScale >= PREVIEW_MAX_SCALE
  const after = large ? null : previewWords
  // Large text has no room for the preview, so the opened row starts with it.
  const moved = large && previewWords ? previewWords : null
  const toggles =
    onOpen !== undefined ||
    moved !== null ||
    (details !== undefined && details !== null && details !== false)
  const type = chatRowType(fontScale)
  const line = { height: type.lineHeight }
  const chevron = toggles ? (
    <View pointerEvents="none" style={[styles.icon, subtitle ? styles.trailing : line]}>
      <ChevronRight
        size={TRANSCRIPT_CHEVRON_SIZE * fontScale}
        color={colors.textMuted}
        strokeWidth={2}
      />
    </View>
  ) : null
  return (
    <View testID={testID}>
      <View style={styles.row}>
        {toggles ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={[label, state, time?.full].filter(Boolean).join(', ')}
            onPress={onOpen ?? (() => setOpen(true))}
            onLongPress={onLongPress}
            style={styles.toggle}
          >
            {({ pressed }) => <View style={[styles.toggleFill, pressed && styles.pressed]} />}
          </Pressable>
        ) : null}
        {/* A row with no button says its state on its mark, read just before its words. */}
        {icon === undefined ? null : (
          <View
            pointerEvents="none"
            accessible={!toggles && state !== null}
            accessibilityLabel={!toggles && state ? state : undefined}
            style={[styles.icon, styles.glyphSlot, line]}
          >
            <MobileNativeChatEventIcon badge={badge} staticWorkingBadge={staticWorkingBadge}>
              {icon}
            </MobileNativeChatEventIcon>
          </View>
        )}
        {/* box-none keeps a subtitle's own buttons tappable over the row's button. */}
        <View pointerEvents="box-none" style={subtitle ? styles.stack : styles.wordsBox}>
          <Text
            pointerEvents={toggles ? 'none' : 'auto'}
            numberOfLines={wordsLines}
            style={[styles.words, type]}
          >
            {typeof children === 'function' ? children(false) : children}
          </Text>
          {subtitle}
        </View>
        {after ? (
          <Text pointerEvents="none" numberOfLines={1} style={[styles.preview, type]}>
            {after}
          </Text>
        ) : null}
        {action ? (
          <View style={subtitle ? styles.trailing : [styles.action, line]}>{action}</View>
        ) : null}
        {subtitle || after ? null : <View pointerEvents="none" style={styles.spacer} />}
        {value !== undefined && value !== null ? (
          <Text
            pointerEvents="none"
            numberOfLines={1}
            style={[
              styles.time,
              chatMetaType(fontScale),
              valueTone === 'failed' && styles.valueFailed,
              valueTone === 'attention' && styles.valueAttention
            ]}
          >
            {value}
          </Text>
        ) : time ? (
          <Text pointerEvents="none" style={[styles.time, chatMetaType(fontScale)]}>
            {time.short}
          </Text>
        ) : null}
        {chevron}
      </View>
      {toggles && !onOpen ? (
        <MobileNativeChatEventSheet
          visible={open}
          onClose={() => close()}
          onAfterClose={() => {
            const after = afterClose.current
            afterClose.current = null
            after?.()
          }}
          title={sheetTitle ?? label}
          subtitle={sheetSubtitle}
        >
          {moved ? <Text style={[styles.moved, type]}>{moved}</Text> : null}
          {typeof details === 'function' ? details(close) : details}
        </MobileNativeChatEventSheet>
      ) : null}
    </View>
  )
}

/** The name in a row's words. */
export function MobileNativeChatEventName({ children }: { children: ReactNode }) {
  const styles = useThemedStyles(stylesSheet)
  return <Text style={styles.name}>{children}</Text>
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    // Every one-line row is 32 pt, so rows that stack keep one pitch.
    minHeight: TURN_LINE_HEIGHT,
    gap: spacing.xsm
  },
  // 44 pt to tap; the pressed fill keeps to the row.
  toggle: {
    position: 'absolute',
    top: -spacing.xsm,
    bottom: -spacing.xsm,
    left: -spacing.xs,
    right: -spacing.xs,
    paddingVertical: spacing.xsm
  },
  toggleFill: { flex: 1, borderRadius: radii.mark },
  pressed: { backgroundColor: colors.translucentFill },
  icon: { flexShrink: 0, justifyContent: 'center' },
  // With the row's 6 pt gap its words start on the text column.
  glyphSlot: {
    width: TRANSCRIPT_GLYPH_SLOT,
    alignItems: 'center',
    marginRight: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT - spacing.xsm
  },
  wordsBox: { flexShrink: 1, minWidth: 0 },
  stack: { flex: 1, minWidth: 0 },
  words: { color: colors.textSecondary },
  // Centred on the words and their subtitle, past the stack's minimum gap.
  trailing: { flexShrink: 0, alignSelf: 'center', marginLeft: spacing.xxs },
  // A name in a row is a step's word like any other: the agent's prose is the only primary text.
  name: { color: colors.textSecondary },
  preview: { flex: 1, minWidth: 0, color: colors.textMuted },
  moved: { color: colors.textMuted },
  action: { flexShrink: 0, justifyContent: 'center' },
  spacer: { flex: 1, minWidth: spacing.sm },
  time: { flexShrink: 0, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  valueFailed: { color: colors.statusRed },
  valueAttention: { color: colors.statusAmber },
  // A 20 pt avatar overflows the glyph's box evenly, so it fills the column.
  mark: { width: ICON, height: ICON, alignItems: 'center', justifyContent: 'center' },
  badge: {
    position: 'absolute',
    right: -4,
    bottom: -4,
    width: 10,
    height: 10,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.chatCanvas
  },
  badgeTop: { bottom: undefined, top: -4 },
  idle: {
    width: BADGE_SPINNER_SIZE,
    height: BADGE_SPINNER_SIZE,
    borderRadius: radii.pill,
    borderWidth: 1.5,
    borderColor: colors.textMuted
  },
  workingDot: {
    width: 6,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.agentWorking
  },
  failed: {
    width: 8,
    height: 8,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.statusRed
  },
  passed: {
    width: 8,
    height: 8,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.statusGreen
  }
}))
