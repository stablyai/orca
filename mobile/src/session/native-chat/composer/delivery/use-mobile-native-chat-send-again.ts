import { useCallback, useEffect, useRef, useSyncExternalStore, type RefObject } from 'react'
import type {
  NativeChatFollowUpBehavior,
  NativeChatSendFollowUp
} from '#shared/native-chat/input/composer/native-chat-follow-up-behavior'
import {
  readMobileNativeChatDraftInputs,
  subscribeMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import {
  readMobileNativeChatBoxQuestion,
  readMobileNativeChatDraft,
  subscribeMobileNativeChatDrafts
} from '../drafts/mobile-native-chat-draft-table'
import type { MobileNativeChatSendProps } from '../mobile-native-chat-composer-props'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import type { MobileNativeChatFailedSend } from './use-mobile-native-chat-send-error'

/** Everything in the message box that decides what a send delivers. */
function readBox(key: string): string {
  const draft = readMobileNativeChatDraft(key)
  const { images, files, pending, skills, targetSelection } = readMobileNativeChatDraftInputs(key)
  return JSON.stringify([
    readMobileNativeChatBoxQuestion(key),
    draft?.text ?? '',
    draft?.skillOrigin ?? null,
    skills,
    images.map(({ id }) => id),
    files.map(({ id, path }) => [id, path]),
    pending ?? 0,
    targetSelection ?? null
  ])
}

/** What `sentAs` takes to go out the same way now; null when it can't. */
function sameDelivery(
  sentAs: NativeChatFollowUpBehavior | null,
  followUp: NativeChatSendFollowUp | null
): { intent?: MobileNativeChatSendIntent } | null {
  if (sentAs === null || !followUp || followUp.action === sentAs) {
    return {}
  }
  return followUp.offersChoice ? { intent: { alternate: true } } : null
}

/** Disabled while the message box can't send either. */
export type MobileNativeChatSendAgain = { onPress: () => void; disabled: boolean }

/** The chat's send, which remembers a message the box got back unsent, and the way to send that one again. */
export function useMobileNativeChatSendAgain(
  send: MobileNativeChatSendProps['onSend'],
  failed: MobileNativeChatFailedSend | undefined,
  {
    key,
    followUp,
    blocked
  }: { key: string | null; followUp: NativeChatSendFollowUp | null; blocked: boolean }
): {
  send: MobileNativeChatSendProps['onSend']
  /** The composer's Send, for the message in the box. */
  sendRef: RefObject<((intent?: MobileNativeChatSendIntent) => void) | null>
  /** Absent unless the box still holds exactly the message that failed, and it could go now. */
  sendAgain: MobileNativeChatSendAgain | undefined
} {
  const sendRef = useRef<(intent?: MobileNativeChatSendIntent) => void>(null)
  const unsent = failed?.unsent ?? null
  const holdsUnsent = () => key !== null && unsent !== null && readBox(key) === unsent.box
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = [
        subscribeMobileNativeChatDrafts(listener),
        subscribeMobileNativeChatDraftInputs(key, listener)
      ]
      return () => stops.forEach((stop) => stop())
    },
    [key]
  )
  const held = useSyncExternalStore(subscribe, holdsUnsent, holdsUnsent)
  const clear = failed?.clear
  const changed = unsent !== null && !held
  useEffect(() => {
    if (changed) {
      clear?.()
    }
  }, [changed, clear])
  const again =
    held && unsent && !failed?.sameMessageFails ? sameDelivery(unsent.sentAs, followUp) : null
  return {
    sendRef,
    send: async (text, intent) => {
      // A queued send brings its own content, so it is never the box's, even with the same words.
      const own =
        key !== null && !intent?.queued && (readMobileNativeChatDraft(key)?.text ?? '') === text
      const box = own ? readBox(key) : null
      const accepted = await send(text, intent)
      // A goal stays with Send, which knows whether the box is still setting one.
      if (!accepted && box !== null && !intent?.goal && readBox(key!) === box) {
        const other = followUp?.action === 'queue' ? 'steer' : 'queue'
        const sentAs = intent?.alternate && followUp?.offersChoice ? other : followUp?.action
        failed?.keepUnsent({ box, sentAs: sentAs ?? null })
      }
      return accepted
    },
    sendAgain: again
      ? {
          disabled: blocked,
          onPress: () => {
            if (holdsUnsent()) {
              sendRef.current?.(again.intent)
            }
          }
        }
      : undefined
  }
}
