import { useState, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle
} from 'react-native'
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  SearchX,
  type LucideIcon
} from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedback, radii, spacing, type, typography, pressedStyle } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { describeLoadError } from './load-error-description'
import { CONTENT_RESIZE_MS, SHEET_CURVE } from '../motion/content-resize-motion'
import { cssTransition, MotionView } from '../motion/css-transition'
import { useFadePresence } from '../motion/use-fade-presence'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useSpinnerWait } from './use-spinner-wait'
import { useSlowWait } from './use-slow-wait'

// (44 - 32) / 2: the button's real touch target reaches 44 pt.
const ACTION_TARGET_PADDING = 6
const STATE_GAP = 6
// Plain CSS on the page: Presence would load Reanimated on every page that can wait.
const slowWaitGrows = cssTransition(['height'], CONTENT_RESIZE_MS, SHEET_CURVE)

export type MobileStateAction = { label: string; onPress: () => void; disabled?: boolean }

type MobileStateViewProps = {
  /** Omitted while loading, which shows a spinner instead. */
  icon?: LucideIcon
  /** A non-Lucide mark, such as a provider logo, drawn where the icon goes. */
  iconElement?: ReactNode
  title: string
  message?: string | null
  /** Raw text a person can open for support, never shown by default. */
  details?: string | null
  action?: MobileStateAction | null
  /** A second action beside the first, such as Back next to an update link. */
  secondaryAction?: MobileStateAction | null
  loading?: boolean
  /** Asks again for a read that hostReadClient doesn't send, once the wait is long; null for a wait on a person or a long job. */
  onRetry?: (() => void) | null
  /** Keeps the content centred above a floating bottom bar. */
  bottomInset?: number
  /** Announces status title and message changes without including child controls or progress. */
  liveRegion?: 'none' | 'polite' | 'assertive'
  /** Full-width content under the message, such as a list of choices. */
  children?: ReactNode
}

/** Every screen's loading, empty, no-match, error and offline state: icon, title, one sentence, one action. */
export function MobileStateView({
  icon: Icon,
  iconElement,
  title,
  message,
  details,
  action,
  secondaryAction,
  loading = false,
  onRetry,
  bottomInset = 0,
  liveRegion,
  children
}: MobileStateViewProps) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const appear = useSpinnerWait(loading)
  return (
    <MotionView
      ref={appear.ref}
      style={[styles.state, { paddingBottom: spacing.xl + bottomInset }, appear.style]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={colors.textSecondary} />
      ) : Icon ? (
        <Icon size={28} color={colors.textMuted} strokeWidth={1.75} />
      ) : (
        iconElement
      )}
      {liveRegion ? (
        <View
          style={styles.liveStatus}
          accessibilityLiveRegion={liveRegion}
          aria-live={liveRegion === 'none' ? 'off' : liveRegion}
        >
          <Text style={loading ? styles.message : styles.title}>{title}</Text>
          {message ? <Text style={styles.message}>{message}</Text> : null}
        </View>
      ) : (
        <>
          <Text style={loading ? styles.message : styles.title}>{title}</Text>
          {message ? <Text style={styles.message}>{message}</Text> : null}
        </>
      )}
      {loading && onRetry !== null ? <SlowWait onRetry={onRetry} /> : null}
      {details ? <MobileStateDetails details={details} /> : null}
      {action && secondaryAction ? (
        <View style={styles.actions}>
          <MobileStateButton {...secondaryAction} />
          <MobileStateButton {...action} />
        </View>
      ) : action ? (
        <MobileStateButton {...action} />
      ) : null}
      {children ? <View style={styles.children}>{children}</View> : null}
    </MotionView>
  )
}

/** Under a spinner that has outlasted an ordinary answer: says so, with Retry when asking again can help. */
function SlowWait({ onRetry }: { onRetry?: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { slow, retry } = useSlowWait(onRetry)
  const note = useFadePresence(slow)
  const reduceMotion = useReduceMotion()
  const [height, setHeight] = useState(0)
  return (
    <MotionView
      style={[styles.slowWait, reduceMotion ? null : slowWaitGrows, { height: slow ? height : 0 }]}
    >
      {note.mounted ? (
        <MotionView
          ref={note.motion.ref}
          style={[styles.slowWaitContent, note.motion.style]}
          onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
        >
          <Text style={styles.message} accessibilityLiveRegion="polite">
            {t('common.slowWait', 'Taking longer than usual')}
          </Text>
          {retry ? <MobileStateButton label={t('common.retry', 'Retry')} onPress={retry} /> : null}
        </MotionView>
      ) : null}
    </MotionView>
  )
}

/** The one action a centred state offers, such as Retry; `inRow`, a row's small line button (a wait's Cancel). */
export function MobileStateButton({
  label,
  onPress,
  disabled,
  inRow = false,
  accessibilityLabel,
  accessibilityHint
}: MobileStateAction & {
  inRow?: boolean
  accessibilityLabel?: string
  accessibilityHint?: string
}) {
  const styles = useThemedStyles(stylesSheet)
  const a11y = {
    onPress,
    disabled,
    accessibilityRole: 'button',
    accessibilityLabel,
    accessibilityHint,
    accessibilityState: { disabled }
  } as const
  if (inRow) {
    return (
      <Pressable
        {...a11y}
        style={({ pressed }) => [
          styles.action,
          styles.actionInRow,
          pressed && styles.actionPressed,
          disabled && styles.actionDisabled
        ]}
        hitSlop={8}
      >
        <Text style={styles.actionText}>{label}</Text>
      </Pressable>
    )
  }
  // The page ignores hitSlop, so the 44 pt target is real padding around the 32 pt button.
  return (
    <Pressable
      {...a11y}
      // Keep opacity on Pressable (collapsable={false}) so pressing never reparents children during Android Fabric screen pops.
      style={({ pressed }) => [
        styles.actionTarget,
        pressed && styles.actionPressed,
        disabled && styles.actionDisabled
      ]}
    >
      <View style={[styles.action, styles.actionInTarget]}>
        <Text style={styles.actionText}>{label}</Text>
      </View>
    </Pressable>
  )
}

// A finger's 44 pt around one small line; the page ignores hitSlop.
const detailsTarget = {
  paddingVertical: 13,
  marginVertical: -13,
  paddingHorizontal: 12,
  marginHorizontal: -12
} as const

/** The raw text behind Details; `children`, the state's buttons, stand before it in one row. */
export function MobileStateDetails({
  details,
  style,
  children
}: {
  details: string | null | undefined
  style?: StyleProp<TextStyle>
  children?: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  if (!details) {
    return <>{children}</>
  }
  const Chevron = open ? ChevronDown : ChevronRight
  const toggle = children ? (
    <View style={styles.actionsWithDetails}>
      {children}
      <Pressable
        style={({ pressed }) => [styles.detailsInRow, pressed && pressedStyle]}
        onPress={() => setOpen(!open)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        <Text style={styles.detailsToggle}>{t('common.details', 'Details')}</Text>
        <Chevron size={14} color={colors.textMuted} />
      </Pressable>
    </View>
  ) : (
    <Pressable
      style={({ pressed }) => [detailsTarget, pressed && pressedStyle]}
      onPress={() => setOpen(!open)}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
    >
      <Text style={styles.detailsToggle}>
        {open ? t('common.hideDetails', 'Hide details') : t('common.details', 'Details')}
      </Text>
    </Pressable>
  )
  return (
    <>
      {toggle}
      {open ? (
        <Text style={[styles.details, style]} selectable>
          {details}
        </Text>
      ) : null}
    </>
  )
}

/** A failure over content that stays: its plain reason, raw text behind Details. */
export function MobileErrorLine({ error, style }: { error: unknown; style: StyleProp<TextStyle> }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { message, details } = describeLoadError(error, t)
  return (
    <>
      <Text style={style} selectable>
        {message}
      </Text>
      {details ? <MobileStateDetails details={details} style={styles.detailsInLine} /> : null}
    </>
  )
}

/** A failed load: the translated reason, raw text behind Details, and Retry when it can help. */
export function MobileLoadErrorState({
  error,
  title,
  onRetry,
  action,
  secondaryAction,
  bottomInset
}: {
  error: unknown
  title?: string
  onRetry?: (() => void) | null
  action?: MobileStateAction | null
  secondaryAction?: MobileStateAction | null
  bottomInset?: number
}) {
  const t = useMobileTranslation()
  const { message, details } = describeLoadError(error, t)
  return (
    <MobileStateView
      icon={CircleAlert}
      title={title ?? t('common.loadError.title', 'Unable to Load')}
      message={message}
      details={details}
      action={
        action !== undefined
          ? action
          : onRetry
            ? { label: t('common.retry', 'Retry'), onPress: onRetry }
            : null
      }
      secondaryAction={secondaryAction}
      bottomInset={bottomInset}
    />
  )
}

/** A search or filter that matched nothing, with the way back out. */
export function MobileNoMatchState({
  message,
  onClear,
  clearLabel,
  secondaryAction,
  bottomInset
}: {
  message?: string
  onClear?: (() => void) | null
  clearLabel?: string
  secondaryAction?: MobileStateAction | null
  bottomInset?: number
}) {
  const t = useMobileTranslation()
  return (
    <MobileStateView
      icon={SearchX}
      title={t('common.noMatch.title', 'No matches')}
      message={message}
      action={
        onClear
          ? {
              label: clearLabel ?? t('common.noMatch.clearSearch', 'Clear search'),
              onPress: onClear
            }
          : null
      }
      secondaryAction={secondaryAction}
      bottomInset={bottomInset}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  children: {
    alignSelf: 'stretch',
    marginTop: spacing.md
  },
  state: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: STATE_GAP
  },
  liveStatus: {
    alignItems: 'center',
    gap: STATE_GAP
  },
  // Empty until it is needed, so it takes back the gap its place would add.
  slowWait: { alignSelf: 'stretch', marginTop: -STATE_GAP },
  // Out of flow, so it keeps its own height while the box grows to it.
  slowWaitContent: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    alignItems: 'center',
    paddingTop: STATE_GAP,
    gap: STATE_GAP
  },
  title: {
    ...type.emptyTitle,
    marginTop: spacing.xs,
    color: colors.textPrimary,
    textAlign: 'center'
  },
  message: {
    ...type.emptyBody,
    maxWidth: 280,
    color: colors.textSecondary,
    textAlign: 'center'
  },
  detailsToggle: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    fontWeight: '600',
    paddingVertical: 2
  },
  details: {
    maxWidth: 300,
    color: colors.textMuted,
    fontSize: 11,
    lineHeight: 15,
    fontFamily: typography.monoFamily,
    textAlign: 'center'
  },
  actionsWithDetails: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    columnGap: spacing.sm
  },
  detailsInRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    minHeight: 44,
    paddingHorizontal: spacing.md
  },
  detailsInLine: { maxWidth: undefined, textAlign: 'left' },
  action: {
    marginTop: spacing.sm,
    minHeight: 32,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: radii.control,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised
  },
  actionTarget: {
    marginTop: spacing.sm - ACTION_TARGET_PADDING,
    paddingVertical: ACTION_TARGET_PADDING
  },
  actionInTarget: { marginTop: 0 },
  // bgRaised is a dark group's own fill, so the edge alone draws it there, as a line button.
  actionInRow: { marginTop: 0, borderColor: colors.floatingCardBorder },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.sm },
  actionPressed: { opacity: feedback.pressedOpacity },
  actionDisabled: { opacity: 0.5 },
  actionText: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '600'
  }
}))
