import { useCallback, useEffect, useRef, useState } from 'react'
import { AccessibilityInfo } from 'react-native'
import { Toast } from '../../ui/components/Toast'
import { toastContent, type ToastContent, type TransientToastAction } from './toast-content'

// Paper Toast: a message alone stays 4 s (M3 short); one with an action 10 s or until acted on.
const MESSAGE_MS = 4_000
const ACTION_MS = 10_000

/** A message that shows for four seconds (ten with an action), for surfaces that cover the session's own toast. */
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
      }, ACTION_MS)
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
    }, MESSAGE_MS)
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

/**
 * The app's one toast, drawn and moved by Paper's Toast: 48 tall across the 16 margins, 8 above
 * `bottomInset`; it rises on spring.default as it fades in and swipes down to dismiss. `lift` raises
 * it at once, e.g. above the keyboard.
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
  const toast =
    content === null
      ? null
      : { message: content.message, action: props.action ?? content.action ?? null }
  return <Toast toast={toast} bottomInset={bottomInset} lift={lift} />
}
