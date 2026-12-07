import { useState, type ReactNode } from 'react'
import { Pressable, Text, View, type LayoutChangeEvent } from 'react-native'
import { ChevronRight, MessageCircleQuestion, X } from 'lucide-react-native'
import { WorkingRing } from '../../../../agents/presentation/AgentStateDot'
import {
  workerActivityBadgeLabel,
  type WorkerActivityBadge
} from '../../../../../../src/shared/orchestration/workers/worker-activity-badge'
import { radii, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'
import { useMobileNativeChatMessageTimeLabel } from './MobileNativeChatMessageTime'
import {
  scaledType,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT
} from './mobile-native-chat-message-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

const ROW_SIZE = 13
const ROW_LEADING = 7
const ICON = 14

/** The row words' type, for a part drawn beside them such as an action that reads as words. */
export function mobileNativeChatEventRowType(fontScale: number) {
  return scaledType(ROW_SIZE, fontScale, ROW_LEADING)
}

export type MobileNativeChatEventBadge = WorkerActivityBadge | 'running' | 'failed'

/** The row's 14pt mark with its state in a badge at the bottom right: a spinner while it runs, a red ✕ when it failed. */
export function MobileNativeChatEventIcon({
  children,
  badge,
  wide = false
}: {
  children: ReactNode
  badge?: MobileNativeChatEventBadge | null
  wide?: boolean
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  return (
    <View style={wide ? styles.markWide : styles.mark}>
      {children}
      {badge ? (
        <View style={styles.badge} testID={`event-badge-${badge}`} aria-hidden>
          {badge === 'running' || badge === 'working' ? (
            <WorkingRing color={colors.agentWorking} style={styles.spinner} />
          ) : badge === 'idle' ? (
            <View style={[styles.spinner, styles.idle]} />
          ) : badge === 'coordinator' ? (
            <MessageCircleQuestion size={8} color={colors.textMuted} strokeWidth={2} />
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
 * One status line in a phone chat: icon · words · action, then chevron and time, all always shown (nothing
 * hovers on a phone). With details the whole row is the button that opens them below, in a quiet fill;
 * the action sits above that button as its own. Its open state lives in the transcript's disclosure store.
 */
export function MobileNativeChatEventRow({
  icon,
  wideIcon = false,
  badge,
  children,
  words,
  label,
  action,
  timestamp,
  details,
  disclosureKey,
  fontScale,
  onLongPress,
  wordsLines = 1,
  subtitle,
  testID
}: {
  icon: ReactNode
  /** True when `icon` is a multi-icon stack wider than a single 14pt mark. */
  wideIcon?: boolean
  /** Its state on the mark; VoiceOver hears it with the row's words. */
  badge?: MobileNativeChatEventBadge | null
  /** The row's words: the name in primary text, the rest muted; given whether its details are open. */
  children?: ReactNode | ((open: boolean) => ReactNode)
  /** In place of `children` and `subtitle`: a long name truncates alone, never hiding what follows. */
  words?: { before: string; name: string; after?: string }
  /** The words as plain text: the row button's name, with the time. */
  label: string
  /** Right after the words, such as an open button. */
  action?: ReactNode
  timestamp?: number | null
  details?: ReactNode
  /** Where the transcript remembers whether this row's details are open. */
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
        : badge
          ? workerActivityBadgeLabel(badge, t)
          : null
  const [open, setOpen] = useMobileNativeChatDisclosure(disclosureKey, false)
  const time = useMobileNativeChatMessageTimeLabel(timestamp)
  const toggles = details !== undefined && details !== null && details !== false
  const type = mobileNativeChatEventRowType(fontScale)
  const line = { height: type.lineHeight }
  return (
    <View testID={testID}>
      <View style={styles.row}>
        {toggles ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={[label, state, time?.full].filter(Boolean).join(', ')}
            accessibilityState={{ expanded: open }}
            onPress={() => setOpen(!open)}
            onLongPress={onLongPress}
            style={({ pressed }) => [styles.toggle, pressed && styles.pressed]}
          />
        ) : null}
        {/* A row with no button says its state on its mark, read just before its words. */}
        <View
          pointerEvents="none"
          accessible={!toggles && state !== null}
          accessibilityLabel={!toggles && state ? state : undefined}
          style={[styles.icon, styles.glyphSlot, line]}
        >
          <MobileNativeChatEventIcon badge={badge} wide={wideIcon}>
            {icon}
          </MobileNativeChatEventIcon>
        </View>
        {words ? (
          // Remounts with new words, so no width measured for the old ones applies to them.
          <EventRowWords
            key={`${words.name}\n${words.after ?? ''}`}
            words={words}
            type={type}
            line={line}
            toggles={toggles}
            action={action}
          />
        ) : (
          // box-none keeps a subtitle's own buttons tappable over the row's button.
          <View pointerEvents="box-none" style={subtitle ? styles.stack : styles.wordsBox}>
            <Text
              pointerEvents={toggles ? 'none' : 'auto'}
              numberOfLines={wordsLines}
              style={[styles.words, type]}
            >
              {typeof children === 'function' ? children(toggles && open) : children}
            </Text>
            {subtitle}
          </View>
        )}
        {action && !words ? (
          <View style={subtitle ? styles.trailing : [styles.action, line]}>{action}</View>
        ) : null}
        {subtitle || words ? null : <View pointerEvents="none" style={styles.spacer} />}
        {toggles ? (
          <View
            pointerEvents="none"
            style={[styles.icon, subtitle ? styles.trailing : line, open && styles.chevronOpen]}
          >
            <ChevronRight size={ICON} color={colors.textMuted} strokeWidth={2} />
          </View>
        ) : null}
        {time ? (
          <Text
            pointerEvents="none"
            style={[styles.time, scaledType(typography.metaSize, fontScale, ROW_LEADING + 1)]}
          >
            {time.short}
          </Text>
        ) : null}
      </View>
      {toggles && open ? <View style={styles.details}>{details}</View> : null}
    </View>
  )
}

type EventRowWordsProps = {
  words: { before: string; name: string; after?: string }
  type: ReturnType<typeof mobileNativeChatEventRowType>
  line: { height: number }
  toggles: boolean
  action: ReactNode
}

type EventRowWordsSize = {
  row: number
  before: number
  action: number
  name: number
  after: number
}

/** The name's width once the words overflow, as the desktop row shares it: name and subject split the room
 *  left after the heading evenly, and one that needs less than half leaves the rest to the other. */
function eventRowNameShare(size: EventRowWordsSize, hasAction: boolean): number | undefined {
  const gap = spacing.xs
  const room = size.row - size.before - gap - (hasAction ? size.action + gap : 0)
  if (size.name + gap + size.after <= room) {
    return undefined
  }
  const half = Math.max(0, (room - gap) / 2)
  return size.name <= half ? size.name : size.after <= half ? room - gap - size.after : half
}

/** A row's words as heading · name · subject; the action follows them, the heading never shrinks. */
function EventRowWords({
  words,
  type,
  line,
  toggles,
  action
}: EventRowWordsProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  // Measured from parts that don't change with the share, and an unseen full copy of the name and
  // subject: React Native has no fit-content cap to share by.
  const [size, setSize] = useState<Partial<EventRowWordsSize>>({})
  const measure = (key: keyof EventRowWordsSize) =>
    words.after
      ? (event: LayoutChangeEvent): void => {
          const width = Math.ceil(event.nativeEvent.layout.width)
          setSize((last) => (last[key] === width ? last : { ...last, [key]: width }))
        }
      : undefined
  const { row, before, name, after } = size
  const share =
    words.after &&
    row !== undefined &&
    before !== undefined &&
    name !== undefined &&
    after !== undefined &&
    (!action || size.action !== undefined)
      ? eventRowNameShare({ row, before, name, after, action: size.action ?? 0 }, Boolean(action))
      : undefined
  const nameShare =
    share === undefined
      ? styles.shrink
      : // A cut name's ellipsis leaves room of its own, so it reaches half into the gap.
        share < (name ?? 0)
        ? { width: share + spacing.xxs, flexShrink: 0, marginRight: -spacing.xxs }
        : // A point over, as the web reports whole pixels and would cut it a fraction short.
          { width: share + 1, flexShrink: 0 }
  return (
    <View pointerEvents="box-none" style={styles.split} onLayout={measure('row')}>
      <Text
        pointerEvents={toggles ? 'none' : 'auto'}
        numberOfLines={1}
        accessibilityLabel={[words.before, words.name, words.after].filter(Boolean).join(' ')}
        onLayout={measure('before')}
        style={[styles.words, styles.before, type]}
      >
        {words.before}
      </Text>
      <View pointerEvents="none" style={styles.shares}>
        <Text aria-hidden numberOfLines={1} style={[styles.name, nameShare, type]}>
          {words.name}
        </Text>
        {words.after ? (
          <Text aria-hidden numberOfLines={1} style={[styles.words, styles.shrink, type]}>
            {words.after}
          </Text>
        ) : null}
      </View>
      {action ? (
        <View onLayout={measure('action')} style={[styles.action, line]}>
          {action}
        </View>
      ) : null}
      {words.after ? (
        <View aria-hidden pointerEvents="none" style={styles.measure}>
          <Text
            selectable={false}
            onLayout={measure('name')}
            numberOfLines={1}
            style={[styles.name, type]}
          >
            {words.name}
          </Text>
          <Text
            selectable={false}
            onLayout={measure('after')}
            numberOfLines={1}
            style={[styles.words, type]}
          >
            {words.after}
          </Text>
        </View>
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
    alignItems: 'flex-start',
    gap: spacing.xsm
  },
  toggle: {
    position: 'absolute',
    top: -spacing.xs,
    bottom: -spacing.xs,
    left: -spacing.xs,
    right: -spacing.xs,
    borderRadius: radii.mark
  },
  pressed: { backgroundColor: colors.translucentFill },
  icon: { flexShrink: 0, justifyContent: 'center' },
  // The transcript's 24 pt glyph slot; with the row's 6 pt gap its words start 8 past it.
  glyphSlot: {
    width: TRANSCRIPT_GLYPH_SLOT,
    alignItems: 'center',
    marginRight: spacing.sm - spacing.xsm
  },
  chevronOpen: { transform: [{ rotate: '90deg' }] },
  wordsBox: { flexShrink: 1, minWidth: 0 },
  stack: { flex: 1, minWidth: 0 },
  words: { color: colors.textMuted },
  // Centred on the words and their subtitle, past the stack's minimum gap.
  trailing: { flexShrink: 0, alignSelf: 'center', marginLeft: spacing.xxs },
  name: { color: colors.textPrimary },
  // Fills the row, as the desktop's. A gap, not a space, since a line's edge spaces don't hold on every
  // platform; the margin stands for the spacer.
  split: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    gap: spacing.xs,
    marginRight: spacing.sm + spacing.xsm
  },
  before: { flexShrink: 0 },
  shares: { flexShrink: 1, minWidth: 0, flexDirection: 'row', gap: spacing.xs },
  shrink: { flexShrink: 1, minWidth: 0 },
  // Bounded by the row, which still tells whether a part needs more than half.
  measure: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    opacity: 0,
    overflow: 'hidden',
    alignItems: 'flex-start'
  },
  action: { flexShrink: 0, justifyContent: 'center' },
  spacer: { flex: 1, minWidth: spacing.sm },
  time: { flexShrink: 0, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  // Indented under the words, on the transcript's text column.
  details: {
    marginLeft: TRANSCRIPT_TEXT_INDENT,
    marginTop: spacing.xxs,
    marginBottom: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingTop: 6,
    paddingBottom: spacing.sm,
    gap: spacing.xs,
    borderRadius: radii.tile,
    // The quietest fill that still reads on the chat canvas, as the desktop's comment fill.
    backgroundColor: colors.bgRaised
  },
  mark: { width: ICON, height: ICON, alignItems: 'center', justifyContent: 'center' },
  markWide: { minWidth: ICON, height: ICON, alignItems: 'center', justifyContent: 'center' },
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
  spinner: { width: 7, height: 7, borderRadius: radii.pill, borderWidth: 1.5 },
  idle: { borderColor: colors.textMuted },
  failed: {
    width: 8,
    height: 8,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.statusRed
  }
}))
