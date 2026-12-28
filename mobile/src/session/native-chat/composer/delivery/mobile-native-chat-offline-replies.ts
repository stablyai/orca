import { mobileNativeChatDraftDestination } from '../drafts/mobile-native-chat-draft-inputs'
import { restoredFiles, restoredImages } from '../drafts/mobile-native-chat-saved-payloads'
import type { MobileNativeChatInFlightSend } from '../drafts/mobile-native-chat-saved-drafts'
import {
  nextMobileNativeChatOfflineSendSeq,
  updateMobileNativeChatOfflineQueue,
  type MobileNativeChatOfflineSend
} from './mobile-native-chat-offline-queue'

export function restoredMobileNativeChatReply(
  send: MobileNativeChatInFlightSend,
  seq: number
): MobileNativeChatOfflineSend {
  return {
    id: send.id,
    seq,
    text: send.text,
    ...(send.alternate ? { alternate: true } : {}),
    ...(send.goal ? { goal: true } : {}),
    ...(send.sessionId ? { sessionId: send.sessionId } : {}),
    ...(send.replySourceMessageId ? { replySourceMessageId: send.replySourceMessageId } : {}),
    ...(send.targetSelection ? { targetSelection: send.targetSelection } : {}),
    skills: send.skills,
    skillOrigin: null,
    images: restoredImages(send.images),
    files: restoredFiles(send.files)
  }
}

export function queueReturnedMobileNativeChatReply(
  scope: string,
  send: MobileNativeChatInFlightSend,
  paused: 'failed' | 'unconfirmed' = 'failed'
): void {
  if (send.priorAttemptAccepted || !mobileNativeChatDraftDestination(scope).active) {
    return
  }
  updateMobileNativeChatOfflineQueue(scope, (current) => {
    const existing = current.find((queued) => queued.id === send.id)
    const { sending: _sending, ...reply } =
      existing ??
      restoredMobileNativeChatReply(
        send,
        send.queueSequence ?? nextMobileNativeChatOfflineSendSeq()
      )
    const returned: MobileNativeChatOfflineSend = {
      ...reply,
      clientMessageId:
        send.kind === 'structured' && send.sessionId ? send.clientMessageId : undefined,
      priorClientMessageIds:
        send.kind === 'structured' && send.sessionId ? send.priorClientMessageIds : undefined,
      paused: send.previouslyUnconfirmed ? 'unconfirmed' : paused
    }
    // Sharing the in-flight id keeps persistence from saving both copies during hand-back.
    return existing
      ? current.map((queued) => (queued === existing ? returned : queued))
      : [...current, returned].sort((left, right) => left.seq - right.seq)
  })
}

export function settleAcceptedMobileNativeChatReplies(
  scope: string,
  sessionId: string,
  accepted: (clientMessageId: string) => boolean
): void {
  updateMobileNativeChatOfflineQueue(scope, (current) => {
    const remaining = current.filter(
      (send) =>
        send.sending ||
        send.sessionId !== sessionId ||
        !(
          (send.clientMessageId && accepted(send.clientMessageId)) ||
          send.priorClientMessageIds?.some(accepted)
        )
    )
    return remaining.length === current.length ? current : remaining
  })
}
