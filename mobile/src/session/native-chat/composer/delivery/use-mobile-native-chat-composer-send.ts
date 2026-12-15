import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Keyboard } from 'react-native'
import { triggerSelection } from '../../../../platform/haptics/haptics'
import type { MobileNativeChatComposerFieldHandle } from '../field/mobile-native-chat-composer-field-skill'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'

/**
 * One composer send at a time. `onAccepted` runs only while the send still belongs to what the
 * user is looking at: the same chat, no newer send completion, and no edit to the composer since.
 */
export function useMobileNativeChatComposerSend({
  sendSurfaceId,
  getSendCompletionGeneration,
  getComposerEditGeneration
}: {
  sendSurfaceId: string
  getSendCompletionGeneration: () => number
  getComposerEditGeneration: () => number
}) {
  const sendingRef = useRef(false)
  const mountedRef = useRef(true)
  const sendSurfaceIdRef = useRef(sendSurfaceId)
  const sendSurfaceGenerationRef = useRef(0)
  useLayoutEffect(() => {
    if (sendSurfaceIdRef.current !== sendSurfaceId) {
      sendSurfaceIdRef.current = sendSurfaceId
      sendSurfaceGenerationRef.current += 1
    }
  }, [sendSurfaceId])
  const [sending, setSending] = useState(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      sendSurfaceGenerationRef.current += 1
    }
  }, [])

  const send = async (deliver: () => Promise<boolean>, onAccepted: () => void): Promise<void> => {
    sendingRef.current = true
    setSending(true)
    triggerSelection()
    const sendSurfaceGeneration = sendSurfaceGenerationRef.current
    const sendCompletionGeneration = getSendCompletionGeneration()
    const composerEditGeneration = getComposerEditGeneration()
    try {
      const accepted = await deliver()
      if (
        accepted &&
        mountedRef.current &&
        sendSurfaceGeneration === sendSurfaceGenerationRef.current &&
        sendCompletionGeneration === getSendCompletionGeneration() &&
        composerEditGeneration === getComposerEditGeneration()
      ) {
        onAccepted()
      }
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  return { sending, inFlight: () => sendingRef.current, send }
}

/** Marks live field text consumed before clearing the draft so trailing blur/composition events do not restore it. */
export function clearMobileNativeChatLiveDraft(
  fieldHandleRef: RefObject<MobileNativeChatComposerFieldHandle | null>,
  onChangeText: (text: string) => void
): void {
  const liveShown = fieldHandleRef.current?.readLiveValue()
  if (liveShown != null) {
    fieldHandleRef.current?.markSent(liveShown)
  }
  onChangeText('')
}

/** Coordinates pre-send live-field IME reconciliation, command interception, and post-send keyboard dismissal. */
export function useMobileNativeChatComposerSubmit({
  fieldHandleRef,
  value,
  displayText,
  attachmentCount,
  sendBlocked,
  editSession,
  sendSurfaceId,
  getSendCompletionGeneration,
  getComposerEditGeneration,
  onChangeText,
  reconcileFieldText,
  resetCursor,
  consumeOrcaCommand,
  consumeBareGoal,
  sendGoal,
  onSend
}: {
  fieldHandleRef: RefObject<MobileNativeChatComposerFieldHandle | null>
  value: string
  displayText: string
  attachmentCount: number
  sendBlocked: boolean
  editSession: boolean
  sendSurfaceId: string
  getSendCompletionGeneration: () => number
  getComposerEditGeneration: () => number
  onChangeText: (text: string) => void
  reconcileFieldText: (shown: string) => string
  resetCursor: () => void
  consumeOrcaCommand: (text: string) => boolean
  consumeBareGoal: (text: string, clearDraft: () => void) => boolean
  sendGoal: (
    deliver: (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>,
    text: string,
    intent?: MobileNativeChatSendIntent
  ) => Promise<boolean>
  onSend: (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>
}) {
  const delivery = useMobileNativeChatComposerSend({
    sendSurfaceId,
    getSendCompletionGeneration,
    getComposerEditGeneration
  })
  const blocked = sendBlocked || delivery.sending
  // An attachment alone is a valid send (desktop parity), so it rides even with no text.
  const canSend = (value.trim().length > 0 || attachmentCount > 0) && !blocked

  const clearLiveDraft = (): void => clearMobileNativeChatLiveDraft(fieldHandleRef, onChangeText)
  const hasLiveText = (): boolean =>
    (fieldHandleRef.current?.readLiveValue() ?? value).trim() !== ''

  const handleSend = async (
    intent?: MobileNativeChatSendIntent,
    keepFocus = false
  ): Promise<void> => {
    if (blocked || delivery.inFlight()) {
      return
    }
    const liveShown = fieldHandleRef.current?.readLiveValue() ?? null
    const sendShown = liveShown ?? displayText
    const sendText =
      liveShown !== null && liveShown !== displayText ? reconcileFieldText(liveShown) : value
    if (
      (sendText.trim().length === 0 && attachmentCount === 0) ||
      // Before goal mode too, so an Orca command never becomes an objective.
      consumeOrcaCommand(sendText) ||
      consumeBareGoal(sendText, clearLiveDraft)
    ) {
      return
    }
    fieldHandleRef.current?.markSent(sendShown)
    // Raw, not trimmed: the send seam owns the wire trim, and a rejection has
    // to hand the user back exactly what they typed (#14819).
    await delivery.send(
      () => sendGoal(onSend, sendText, intent),
      () => {
        resetCursor()
        // Why: the turn is now the agent's — the keyboard would cover the reply.
        // A rejected send keeps it up so the handed-back draft stays editable.
        if (!editSession && !keepFocus) {
          Keyboard.dismiss()
        }
      }
    )
  }

  return { sending: delivery.sending, canSend, hasLiveText, handleSend }
}
