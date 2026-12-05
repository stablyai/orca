import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AccessibilityInfo, Pressable, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { transientToastStylesSheet } from './transient-toast-styles'
import { toastContent, type ToastContent, type TransientToastAction } from './toast-content'
import { useMotionState } from '../motion/page-motion'
import { MotionView } from '../motion/css-transition'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { MOTION_ROLES } from '../motion/motion-roles'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

const { toastIn, toastOut } = MOTION_ROLES

/** A message that shows for three seconds (five with an action), for surfaces that cover the session's own toast. */
export function useTransientToast() {
  const [message, setMessage] = useState<string | null>(null)
  const [action, setAction] = useState<TransientToastAction | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // A plain toast (such as an unrelated error) queues behind an active action toast so Undo stays reachable.
  const activeAction = useRef(false)
  const queuedMessage = useRef<string | null>(null)
  const generation = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])
  const present = useCallback((text: string, next?: TransientToastAction) => {
    clearTimeout(timer.current)
    generation.current += 1
    const gen = generation.current
    const finishAction = () => {
      activeAction.current = false
      const queued = queuedMessage.current
      queuedMessage.current = null
      if (queued !== null) {
        present(queued)
      } else {
        setMessage(null)
        setAction(null)
      }
    }
    if (next) {
      activeAction.current = true
      const wrapped: TransientToastAction = {
        label: next.label,
        onPress: () => {
          activeAction.current = false
          clearTimeout(timer.current)
          const before = generation.current
          next.onPress()
          if (generation.current === before) {
            finishAction()
          } else {
            // The action surfaced a fresher toast; drop any stale message queued behind it.
            queuedMessage.current = null
          }
        }
      }
      setMessage(text)
      setAction(wrapped)
      // The toast has no focus or live region, so announce it on both platforms.
      AccessibilityInfo.announceForAccessibility(`${text}. ${next.label}`)
      timer.current = setTimeout(() => {
        if (generation.current === gen) {
          finishAction()
        }
      }, 5_000)
      return
    }
    activeAction.current = false
    queuedMessage.current = null
    setMessage(text)
    setAction(null)
    AccessibilityInfo.announceForAccessibility(text)
    timer.current = setTimeout(() => {
      if (generation.current === gen) {
        setMessage(null)
        setAction(null)
      }
    }, 3_000)
  }, [])
  const show = useCallback(
    (text: string, next?: TransientToastAction) => {
      if (!next && activeAction.current) {
        queuedMessage.current = text
        return
      }
      present(text, next)
    },
    [present]
  )
  const showToast = useCallback(
    (toast: string | ToastContent) => {
      const { message: text, action: next } = toastContent(toast)
      show(text, next ?? undefined)
    },
    [show]
  )
  return { message, action, showToast, showActionToast: show }
}

type ShownToast = {
  message: string
  action: TransientToastAction | null
  name: string | null
  /** Undefined for a plain toast; null for a notice answered and kept in its layout. */
  dismiss: TransientToastAction | null | undefined
}

function sameToast(a: ShownToast | null, b: ShownToast): boolean {
  return (
    a !== null &&
    a.message === b.message &&
    a.action === b.action &&
    a.name === b.name &&
    a.dismiss === b.dismiss
  )
}

/**
 * The app's one toast: it rises 8 pt from the bottom as it fades in (250 ms) and fades out in
 * 150 ms, on the compositor on pages. `lift` raises it at once, e.g. above the keyboard.
 */
export function TransientToast({
  bottomInset,
  lift = 0,
  ...props
}: {
  /** Words alone, or the shared toast shape with its action. */
  message: string | ToastContent | null
  bottomInset: number
  action?: TransientToastAction | null
  lift?: number
}) {
  const content = props.message === null ? null : toastContent(props.message)
  const message = content?.message ?? null
  const action = props.action ?? content?.action ?? null
  const transientToastStyles = useThemedStyles(transientToastStylesSheet)
  const colors = useMobileColors()
  // The last message stays drawn while it fades out; a new one replaces it at once.
  const [shown, setShown] = useState<ShownToast | null>(null)
  const [phase, setPhase] = useState<'hidden' | 'in' | 'out'>('hidden')
  // Tapping the action is done with the toast: it fades out though its caller still holds it.
  const [dismissed, setDismissed] = useState<ShownToast | null>(null)
  const incoming: ShownToast | null = message
    ? { message, action, name: content?.name ?? null, dismiss: content?.dismiss }
    : null
  const current = incoming && !sameToast(dismissed, incoming) ? incoming : null
  if (current && !sameToast(shown, current)) {
    setShown(current)
  }
  // After a commit, so a toast that's there as the screen mounts still rises in.
  const up = current !== null
  useLayoutEffect(() => {
    setPhase((phaseNow) => (up ? 'in' : phaseNow === 'in' ? 'out' : phaseNow))
  }, [up])
  useEffect(() => {
    if (phase !== 'out') {
      return undefined
    }
    const timer = setTimeout(() => setPhase('hidden'), toastOut.opacityMs)
    return () => clearTimeout(timer)
  }, [phase])
  const motion = useMotionState(
    phase === 'in'
      ? { opacity: 1, translateY: 0 }
      : { opacity: 0, translateY: phase === 'out' ? 0 : toastIn.fromTranslateY },
    { duration: phase === 'in' ? toastIn.ms : toastOut.opacityMs, curve: EASE_OUT }
  )
  const drawn = phase === 'hidden' ? null : shown
  // Only a shown toast with an action takes taps; text alone never covers what's under it.
  const pointerEvents = phase === 'in' && (drawn?.action || drawn?.dismiss) ? 'box-none' : 'none'
  // The live region stays mounted so a screen reader hears the message appear; the page has no announceForAccessibility.
  return (
    <View
      accessibilityLiveRegion="polite"
      pointerEvents={pointerEvents}
      style={[
        transientToastStyles.toast,
        { bottom: bottomInset + spacing.lg, transform: [{ translateY: -lift }] }
      ]}
    >
      <MotionView
        ref={motion.ref}
        style={[motion.style, drawn?.dismiss !== undefined && transientToastStyles.noticeMotion]}
        pointerEvents={pointerEvents}
      >
        {drawn && drawn.dismiss !== undefined ? (
          // A notice kept up until answered: one 44 pt line whose targets sit inside it.
          <View
            style={[
              transientToastStyles.toastText,
              transientToastStyles.notice,
              !drawn.dismiss && transientToastStyles.noticeAnswered
            ]}
          >
            <ToastMessage text={drawn.message} name={drawn.name} noticeLine />
            {drawn.action ? (
              // Show and its Undo are one element, so focus stays on it as the words change.
              <Pressable
                key="action"
                onPress={drawn.action.onPress}
                accessibilityRole="button"
                style={({ pressed }) => [
                  transientToastStyles.noticeAction,
                  pressed && transientToastStyles.actionPressed
                ]}
              >
                <Text style={transientToastStyles.action}>{drawn.action.label}</Text>
              </Pressable>
            ) : null}
            {drawn.dismiss ? (
              <Pressable
                key="dismiss"
                onPress={() => {
                  setDismissed(drawn)
                  drawn.dismiss?.onPress()
                }}
                accessibilityRole="button"
                accessibilityLabel={drawn.dismiss.label}
                style={({ pressed }) => [
                  transientToastStyles.noticeDismiss,
                  pressed && transientToastStyles.actionPressed
                ]}
              >
                <X size={16} color={colors.textMuted} strokeWidth={2.2} />
              </Pressable>
            ) : null}
          </View>
        ) : drawn?.action ? (
          <View style={[transientToastStyles.toastText, transientToastStyles.withAction]}>
            <ToastMessage text={drawn.message} name={drawn.name} />
            <Pressable
              onPress={() => {
                setDismissed(drawn)
                drawn.action?.onPress()
              }}
              accessibilityRole="button"
              style={({ pressed }) => [
                transientToastStyles.actionPress,
                pressed && transientToastStyles.actionPressed
              ]}
            >
              <Text style={transientToastStyles.action}>{drawn.action.label}</Text>
            </Pressable>
          </View>
        ) : drawn ? (
          <Text style={transientToastStyles.toastText}>{drawn.message}</Text>
        ) : null}
      </MotionView>
    </View>
  )
}

/** The message on one line when it carries a name: the name clips first, the words around it never. */
function ToastMessage({
  text,
  name,
  noticeLine = false
}: {
  text: string
  name: string | null
  noticeLine?: boolean
}) {
  const styles = useThemedStyles(transientToastStylesSheet)
  const at = name ? text.indexOf(name) : -1
  if (!name || at < 0) {
    return (
      <Text style={styles.message} numberOfLines={noticeLine ? 1 : undefined}>
        {text}
      </Text>
    )
  }
  // A one-line text drops an edge space on the page, so the space between parts is a margin.
  const before = text.slice(0, at).trimEnd()
  const after = text.slice(at + name.length)
  const afterTrimmed = after.trimStart()
  return (
    <View style={styles.messageLine} accessible accessibilityLabel={text}>
      {before ? (
        <Text
          style={[
            styles.message,
            styles.messageFixed,
            before.length < at && styles.messageSpaceAfter
          ]}
          numberOfLines={1}
        >
          {before}
        </Text>
      ) : null}
      <Text style={[styles.message, styles.messageName]} numberOfLines={1} ellipsizeMode="tail">
        {name}
      </Text>
      {afterTrimmed ? (
        <Text
          style={[
            styles.message,
            styles.messageFixed,
            afterTrimmed.length < after.length && styles.messageSpaceBefore
          ]}
          numberOfLines={1}
        >
          {afterTrimmed}
        </Text>
      ) : null}
    </View>
  )
}
