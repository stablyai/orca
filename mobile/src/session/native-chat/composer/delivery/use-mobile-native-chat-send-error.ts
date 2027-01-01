import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { StructuredAgentSessionCommandRefusalCause } from '#shared/agent-session/view/structured-agent-session-composer'
import type { NativeChatFollowUpBehavior } from '#shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { triggerError } from '../../../../platform/haptics/haptics'

// Keep command-refusal causes only while the chat still shows the work that caused them.
type MobileNativeChatSendErrorDetails = {
  refusedWhile?: StructuredAgentSessionCommandRefusalCause
  /** The message itself says it was not sent, so the composer need not. */
  shownInChat?: true
}

export type MobileNativeChatSendErrorReporter = (
  message: string,
  details?: MobileNativeChatSendErrorDetails
) => void

export type MobileNativeChatCommandRefusalCauses = Readonly<
  Partial<Record<StructuredAgentSessionCommandRefusalCause, boolean>>
>

const NATIVE_CHAT_SEND_ERROR_HOLD_MS = 4000
const NATIVE_CHAT_SEND_ERROR_TOAST_MS = 1600

/** A message the box got back: what the box held, and whether it was to queue or steer. */
type MobileNativeChatUnsentMessage = { box: string; sentAs: NativeChatFollowUpBehavior | null }

export type MobileNativeChatFailedSend = {
  /** Its error stays until the next send or a dismissal. */
  unsent: MobileNativeChatUnsentMessage | null
  keepUnsent: (message: MobileNativeChatUnsentMessage) => void
}

// Show failures beside the composer because the keyboard covers toasts; scope banners per terminal so tab switches cannot misattribute them.
export function useMobileNativeChatSendError(args: {
  scopeKey: string | null
  showToast: (message: string, durationMs?: number) => void
}): {
  message: string | null
  show: MobileNativeChatSendErrorReporter
  clear: () => void
  keepWhile: (causes: MobileNativeChatCommandRefusalCauses | null) => void
  bannerMountedRef: MutableRefObject<boolean>
} & MobileNativeChatFailedSend {
  const [error, setError] = useState<
    | ({
        scopeKey: string | null
        message: string
        unsent?: MobileNativeChatUnsentMessage
      } & MobileNativeChatSendErrorDetails)
    | null
  >(null)
  if (error && error.scopeKey !== args.scopeKey) {
    setError(null)
  }
  const visibleError = error?.scopeKey === args.scopeKey ? error : null
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const bannerMountedRef = useRef(false)
  const showToastRef = useRef(args.showToast)
  showToastRef.current = args.showToast
  // Late write callbacks compare captured and live scope before painting or clearing another tab’s banner.
  const liveScopeRef = useRef(args.scopeKey)
  liveScopeRef.current = args.scopeKey
  const scopeKey = args.scopeKey
  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])
  const clear = useCallback(() => {
    if (liveScopeRef.current !== scopeKey) {
      return
    }
    clearTimer()
    setError(null)
  }, [clearTimer, scopeKey])
  const show = useCallback(
    (next: string, details?: MobileNativeChatSendErrorDetails) => {
      // A refused or failed send buzzes (MobilePendingButton's rule), felt even when the banner is covered.
      triggerError()
      // Fall back to toast after leaving chat or changing tabs so late failures remain visible without misattribution.
      if (liveScopeRef.current !== scopeKey || !bannerMountedRef.current) {
        showToastRef.current(next, NATIVE_CHAT_SEND_ERROR_TOAST_MS)
        return
      }
      if (details?.shownInChat) {
        return
      }
      clearTimer()
      setError({ scopeKey, message: next, ...details })
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        setError(null)
      }, NATIVE_CHAT_SEND_ERROR_HOLD_MS)
    },
    [clearTimer, scopeKey]
  )
  useEffect(() => {
    clearTimer()
  }, [clearTimer, scopeKey])
  useEffect(
    () => () => {
      // Clear the render-written mounted ref on unmount or deferred failures target a missing banner and disappear.
      bannerMountedRef.current = false
      clearTimer()
    },
    [clearTimer]
  )
  const keepUnsent = useCallback(
    (unsent: MobileNativeChatUnsentMessage) => {
      if (liveScopeRef.current === scopeKey) {
        clearTimer()
        setError((current) => current && { ...current, unsent })
      }
    },
    [clearTimer, scopeKey]
  )
  const keepWhile = (causes: MobileNativeChatCommandRefusalCauses | null) => {
    // Drop ended causes permanently; their later recurrence does not revive this refusal.
    const refusedWhile = visibleError?.refusedWhile
    if (refusedWhile !== undefined && causes?.[refusedWhile] === false) {
      setError(null)
    }
  }
  return {
    message: visibleError?.message ?? null,
    unsent: visibleError?.unsent ?? null,
    keepUnsent,
    show,
    clear,
    keepWhile,
    bannerMountedRef
  }
}
