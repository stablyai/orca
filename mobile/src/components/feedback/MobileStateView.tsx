import { useLayoutEffect, useState, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle
} from 'react-native'
import { CircleAlert, SearchX, type LucideIcon } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedback, radii, spacing, type, typography, pressedStyle } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { describeLoadError } from './load-error-description'
import { useMotionState } from '../motion/page-motion'
import { CONTENT_RESIZE_MS, SHEET_CURVE } from '../motion/content-resize-motion'
import { cssTransition, MotionView } from '../motion/css-transition'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { MOTION_ROLES } from '../motion/motion-roles'
import { useFadePresence } from '../motion/use-fade-presence'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { endSpinnerWait, startSpinnerWait } from './spinner-wait'
import { useSlowWait } from './use-slow-wait'

const { contentSwap } = MOTION_ROLES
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
  children
}: MobileStateViewProps) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  // A wait shorter than the delay draws nothing, so a fast load doesn't flash a spinner.
  const [spinner, setSpinner] = useState<{ fadeMs: number } | null>(null)
  useLayoutEffect(() => {
    if (!loading) {
      setSpinner(null)
      return undefined
    }
    const { delayMs, ...wait } = startSpinnerWait()
    if (wait.spinning) {
      setSpinner({ fadeMs: 0 })
      return () => endSpinnerWait(wait)
    }
    const timer = setTimeout(() => {
      wait.spinning = true
      setSpinner({ fadeMs: contentSwap.spinnerFadeMs })
    }, delayMs)
    return () => {
      clearTimeout(timer)
      endSpinnerWait(wait)
    }
  }, [loading])
  const appear = useMotionState(
    { opacity: loading && spinner === null ? 0 : 1 },
    // Only the delayed entrance fades; a view that turns into a wait hides at once.
    { duration: loading && spinner !== null ? spinner.fadeMs : 0, curve: EASE_OUT }
  )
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
      <Text style={loading ? styles.message : styles.title}>{title}</Text>
      {message ? <Text style={styles.message}>{message}</Text> : null}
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
  accessibilityLabel
}: MobileStateAction & { inRow?: boolean; accessibilityLabel?: string }) {
  const styles = useThemedStyles(stylesSheet)
  const a11y = {
    onPress,
    disabled,
    accessibilityRole: 'button',
    accessibilityLabel,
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

export function MobileStateDetails({
  details,
  style
}: {
  details: string
  style?: StyleProp<TextStyle>
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Pressable
        style={({ pressed }) => pressed && pressedStyle}
        onPress={() => setOpen(!open)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        <Text style={styles.detailsToggle}>
          {open ? t('common.hideDetails', 'Hide details') : t('common.details', 'Details')}
        </Text>
      </Pressable>
      {open ? (
        <Text style={[styles.details, style]} selectable>
          {details}
        </Text>
      ) : null}
    </>
  )
}

/** A failure over content that stays: its plain reason, raw text behind Details. */
export function MobileErrorLine({
  error,
  style,
  anyLength = false
}: {
  error: unknown
  style: StyleProp<TextStyle>
  /** Orca's own words may be the error here, and those are never too long to show. */
  anyLength?: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { message, details } = describeLoadError(error, t, anyLength ? Infinity : undefined)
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
  bottomInset
}: {
  error: unknown
  title?: string
  onRetry?: (() => void) | null
  action?: MobileStateAction | null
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
