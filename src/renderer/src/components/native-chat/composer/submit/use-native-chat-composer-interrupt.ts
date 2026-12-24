import { useCallback, useEffect, useId, useRef } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { sendRuntimePtyInput } from '@/runtime/hosted-terminals/input/runtime-terminal-input-send'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  NATIVE_CHAT_ESCAPE_CONFIRM_MS,
  decideNativeChatEscapeStop,
  nativeChatEscapeStopBehavior,
  type NativeChatEscapeConfirmPending
} from '../../../../../../shared/native-chat/input/composer/native-chat-escape-stop'
import type { NativeChatResolvedTarget } from './native-chat-composer-target'

// Write ESC through the PTY path so existing input observers infer interrupt intent just as for xterm.
const ESC = '\x1b'

/** Use structured Stop for a running turn; otherwise send the TUI’s ESC interrupt. */
export function useNativeChatComposerInterrupt(
  scopeKey: string,
  draft: string,
  args: {
    /** A prompt card owns the input: Escape must not reach the agent as Deny. */
    inert?: boolean
    cancelPendingSends: () => void
    /** Escape cancels these after their draft was cleared, so confirm mode gates them too. */
    hasPendingSends: () => boolean
    isWorking: boolean
    onStop?: () => void
    resolveTarget: () => NativeChatResolvedTarget | null
  }
): { interrupt: () => void; handleEscape: (repeated?: boolean) => void } {
  const { inert, cancelPendingSends, hasPendingSends, isWorking, onStop, resolveTarget } = args
  const behavior = useAppStoreKey('settings', nativeChatEscapeStopBehavior)
  const t = useTranslate()
  const noticeId = useId()
  const pending = useRef<NativeChatEscapeConfirmPending | null>(null)
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearConfirmation = useCallback(() => {
    if (confirmTimer.current !== null) {
      clearTimeout(confirmTimer.current)
      confirmTimer.current = null
    }
    pending.current = null
    toast.dismiss(noticeId)
  }, [noticeId])
  useEffect(
    () => clearConfirmation,
    [scopeKey, draft, inert, isWorking, behavior, clearConfirmation]
  )
  const interrupt = useCallback(() => {
    if (inert) {
      return
    }
    clearConfirmation()
    cancelPendingSends()
    if (isWorking && onStop) {
      onStop()
      return
    }
    const target = resolveTarget()
    if (target) {
      sendRuntimePtyInput(target.ptyId, ESC, 'driving')
    }
  }, [inert, clearConfirmation, cancelPendingSends, isWorking, onStop, resolveTarget])
  const handleEscape = useCallback(
    (repeated = false) => {
      if (inert) {
        return
      }
      const decision = decideNativeChatEscapeStop({
        behavior,
        repeated,
        needsConfirmation: isWorking || hasPendingSends(),
        pending: pending.current,
        scopeKey,
        draft,
        now: Date.now()
      })
      if (decision.action === 'ignore') {
        if (!decision.pending) {
          clearConfirmation()
        } else {
          pending.current = decision.pending
        }
        return
      }
      if (decision.action === 'arm') {
        clearConfirmation()
        pending.current = decision.pending
        confirmTimer.current = setTimeout(clearConfirmation, NATIVE_CHAT_ESCAPE_CONFIRM_MS)
        toast.message(
          t('components.native-chat.composer.confirmEscapeStop', 'Press Esc again to stop'),
          { id: noticeId, duration: NATIVE_CHAT_ESCAPE_CONFIRM_MS }
        )
        return
      }
      interrupt()
    },
    [
      inert,
      behavior,
      isWorking,
      hasPendingSends,
      scopeKey,
      draft,
      clearConfirmation,
      noticeId,
      t,
      interrupt
    ]
  )
  return { interrupt, handleEscape }
}
