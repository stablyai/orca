import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { triggerSelection } from '../../../../platform/haptics/haptics'
import { Keyboard } from 'react-native'
import type { MobileNativeChatComposerProps as Composer } from '../mobile-native-chat-composer-props'
import type { useMobileNativeChatComposerGoalMode } from '../commands/use-mobile-native-chat-composer-goal-mode'
import type { useMobileNativeChatOrcaCommands } from '../commands/use-mobile-native-chat-orca-commands'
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

export async function submitMobileNativeChatDraft(
  {
    canSend,
    delivery,
    orca,
    goal
  }: {
    canSend: boolean
    delivery: ReturnType<typeof useMobileNativeChatComposerSend>
    orca: Pick<ReturnType<typeof useMobileNativeChatOrcaCommands>, 'consume'>
    goal: Pick<ReturnType<typeof useMobileNativeChatComposerGoalMode>, 'consumeBareGoal' | 'send'>
  },
  {
    value,
    onChangeText,
    send,
    intent
  }: {
    value: string
    onChangeText: Composer['onChangeText']
    send: Composer['onSend']
    intent?: MobileNativeChatSendIntent
  },
  {
    keepFocus,
    editSession,
    resetCursor
  }: {
    keepFocus: boolean
    editSession: Composer['editSession']
    resetCursor: () => void
  }
): Promise<void> {
  if (
    !canSend ||
    delivery.inFlight() ||
    orca.consume(value) ||
    goal.consumeBareGoal(value, () => onChangeText(''))
  ) {
    return
  }
  // The send seam owns the wire trim, so rejection returns the exact typed draft.
  await delivery.send(
    () => goal.send(send, value, intent),
    () => {
      resetCursor()
      if (!editSession && !keepFocus) {
        Keyboard.dismiss()
      }
    }
  )
}
