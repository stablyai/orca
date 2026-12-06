import { useEffect, useState, type ReactNode } from 'react'
import { CircleAlert, SearchX, WifiOff, type LucideIcon } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Button } from '../../ui/components/Button'
import { Spinner } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressScaleStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { describeLoadError } from './load-error-description'
import { useMotionState } from '../motion/page-motion'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { MOTION_ROLES } from '../motion/motion-roles'

const { contentSwap } = MOTION_ROLES
// The pt-6 above, mirrored below the content and lifted over a floating bottom bar.
const EDGE_PADDING = 24
const DETAILS_HIT_SLOP = 8

export type MobileStateAction = { label: string; onPress: () => void }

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
  /** Keeps the content centred above a floating bottom bar. */
  bottomInset?: number
  /** Full-width content under the message, such as a list of choices. */
  children?: ReactNode
}

/**
 * Every screen's loading, empty, no-match, error and offline state, drawn as Paper's EmptyState:
 * icon, title, one sentence, one primary button and a text link under it.
 */
export function MobileStateView(props: MobileStateViewProps) {
  return <StateView {...props} />
}

// `actionAsLink`: a search that matched nothing offers its way out as a link, never a primary button.
function StateView({
  icon,
  iconElement,
  title,
  message,
  details,
  action,
  secondaryAction,
  loading = false,
  bottomInset = 0,
  children,
  actionAsLink = false
}: MobileStateViewProps & { actionAsLink?: boolean }) {
  const colors = useUiColors()
  // A wait shorter than the delay draws nothing, so a fast load doesn't flash a spinner.
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (!loading) {
      setWaited(false)
      return undefined
    }
    const timer = setTimeout(() => setWaited(true), contentSwap.spinnerDelayMs)
    return () => clearTimeout(timer)
  }, [loading])
  const appear = useMotionState(
    { opacity: loading && !waited ? 0 : 1 },
    // Only the delayed entrance fades; a view that turns into a wait hides at once.
    { duration: loading && waited ? contentSwap.spinnerFadeMs : 0, curve: EASE_OUT }
  )
  const mark = loading ? null : icon ? (
    <Icon icon={icon} size={32} color={colors.mutedForeground} />
  ) : (
    iconElement
  )
  return (
    <MotionSurface
      ref={appear.ref}
      className="flex-1 items-center justify-center px-8 pt-6"
      style={[{ paddingBottom: EDGE_PADDING + bottomInset }, appear.style]}
    >
      {loading ? <Spinner label={title} /> : mark}
      {loading ? null : (
        <View className={mark ? 'items-center gap-1 pt-3' : 'items-center gap-1'}>
          <Text variant="title" className="text-center">
            {title}
          </Text>
          {message ? (
            <Text variant="subhead" tone="muted" className="text-center">
              {message}
            </Text>
          ) : null}
        </View>
      )}
      {loading && message ? (
        <Text variant="subhead" tone="muted" className="text-center">
          {message}
        </Text>
      ) : null}
      {details ? <MobileStateDetails details={details} /> : null}
      {action ? (
        <View className="items-center gap-3 pt-6">
          {actionAsLink ? (
            <MobileStateLink {...action} />
          ) : (
            <Button label={action.label} onPress={action.onPress} />
          )}
          {secondaryAction ? <MobileStateLink {...secondaryAction} /> : null}
        </View>
      ) : null}
      {children ? <View className="mt-3 self-stretch">{children}</View> : null}
    </MotionSurface>
  )
}

/** The one action a centred state offers, such as Retry; `inRow`, a row's small line button (a wait's Cancel). */
export function MobileStateButton({
  label,
  onPress,
  disabled,
  inRow = false,
  accessibilityLabel
}: MobileStateAction & { disabled?: boolean; inRow?: boolean; accessibilityLabel?: string }) {
  return inRow ? (
    <Button
      label={label}
      onPress={onPress}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel}
      variant="secondary"
      size="sm"
    />
  ) : (
    <Button
      label={label}
      onPress={onPress}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel}
      className="mt-2"
    />
  )
}

// Paper EmptyState's text link. The page ignores hitSlop, so the 44 pt target is real padding
// pulled back out of the layout.
function MobileStateLink({ label, onPress }: MobileStateAction) {
  const reduceMotion = useReduceMotion()
  return (
    <Pressable accessibilityRole="button" onPress={onPress} className="-my-3 py-3">
      {({ pressed }) => (
        <MotionSurface style={pressScaleStyle(pressed, reduceMotion)}>
          <Text variant="subhead" tone="brand" className="text-center">
            {label}
          </Text>
        </MotionSurface>
      )}
    </Pressable>
  )
}

function MobileStateDetails({ details }: { details: string }) {
  const t = useMobileTranslation()
  const reduceMotion = useReduceMotion()
  const [open, setOpen] = useState(false)
  return (
    <View className="items-center gap-2 pt-3">
      <Pressable
        onPress={() => setOpen(!open)}
        hitSlop={DETAILS_HIT_SLOP}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        {({ pressed }) => (
          <MotionSurface style={pressScaleStyle(pressed, reduceMotion)}>
            <Text variant="footnote" tone="muted" weight="semibold">
              {open ? t('common.hideDetails', 'Hide details') : t('common.details', 'Details')}
            </Text>
          </MotionSurface>
        )}
      </Pressable>
      {open ? (
        <Text variant="mono" tone="muted" className="text-center" selectable>
          {details}
        </Text>
      ) : null}
    </View>
  )
}

/** A failed load: the translated reason, raw text behind Details, and Retry when it can help. */
export function MobileLoadErrorState({
  error,
  title,
  onRetry,
  bottomInset
}: {
  error: unknown
  title?: string
  onRetry?: (() => void) | null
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
      action={onRetry ? { label: t('common.retry', 'Retry'), onPress: onRetry } : null}
      bottomInset={bottomInset}
    />
  )
}

/** The host is unreachable and the screen has nothing to show: say so and offer a reconnect. */
export function MobileOfflineState({
  hostName,
  message,
  onReconnect,
  bottomInset
}: {
  hostName?: string | null
  /** Replaces the default advice, e.g. with when the stored data around this state was read. */
  message?: string
  onReconnect?: (() => void) | null
  bottomInset?: number
}) {
  const t = useMobileTranslation()
  return (
    <MobileStateView
      icon={WifiOff}
      title={
        hostName
          ? t('common.offline.waitingFor', 'Waiting for {{host}}', { host: hostName })
          : t('common.offline.waiting', 'Waiting for host')
      }
      message={
        message ?? t('common.offline.message', 'Check that the host is awake and Orca is running.')
      }
      action={
        onReconnect
          ? { label: t('common.offline.reconnect', 'Reconnect'), onPress: onReconnect }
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
  bottomInset
}: {
  message?: string
  onClear?: (() => void) | null
  clearLabel?: string
  bottomInset?: number
}) {
  const t = useMobileTranslation()
  return (
    <StateView
      actionAsLink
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
      bottomInset={bottomInset}
    />
  )
}
