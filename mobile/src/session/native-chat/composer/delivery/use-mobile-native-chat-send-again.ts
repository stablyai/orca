import { useCallback, useRef, useSyncExternalStore, type RefObject } from 'react'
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
import type { MobileNativeChatSendProps } from '../MobileNativeChatComposer'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import type { MobileNativeChatFailedSend } from './use-mobile-native-chat-send-error'

/** Everything in the message box that decides what a send delivers. */
function readBox(key: string): string {
  const draft = readMobileNativeChatDraft(key)
  const { images, files, skills, targetSelection } = readMobileNativeChatDraftInputs(key)
  return JSON.stringify([
    readMobileNativeChatBoxQuestion(key),
    draft?.text ?? '',
    draft?.skillOrigin ?? null,
    skills,
    images.map(({ id }) => id),
    files.map(({ id }) => id),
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

/** The chat's send, which remembers a message the box got back unsent, and the way to send that one again. */
export function useMobileNativeChatSendAgain(
  send: MobileNativeChatSendProps['onSend'],
  key: string | null,
  followUp: NativeChatSendFollowUp | null,
  failed: MobileNativeChatFailedSend | undefined
): {
  send: MobileNativeChatSendProps['onSend']
  /** The composer's Send, for the message in the box. */
  sendRef: RefObject<((intent?: MobileNativeChatSendIntent) => void) | null>
  /** Absent unless the box still holds exactly the message that failed. */
  sendAgain: (() => void) | undefined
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
  const again = held && unsent ? sameDelivery(unsent.sentAs, followUp) : null
  return {
    sendRef,
    send: async (text, intent) => {
      const own = key !== null && readMobileNativeChatDraft(key)?.text === text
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
      ? () => {
          if (holdsUnsent()) {
            sendRef.current?.(again.intent)
          }
        }
      : undefined
  }
}
