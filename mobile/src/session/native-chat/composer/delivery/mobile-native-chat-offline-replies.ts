import type { MobileStructuredSendReceipt } from './mobile-structured-send-recorded-read'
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

type Disposition = MobileStructuredSendReceipt['disposition']

export function mobileStructuredReplyTakenOver(disposition: Disposition): boolean {
  return disposition === 'accepted' || disposition === 'waiting'
}

export function settleRecordedMobileNativeChatReplies(
  scope: string,
  sessionId: string,
  disposition: (clientMessageId: string) => Disposition
): void {
  updateMobileNativeChatOfflineQueue(scope, (current) => {
    const next: MobileNativeChatOfflineSend[] = []
    for (const send of current) {
      if (send.sending || send.sessionId !== sessionId) {
        next.push(send)
        continue
      }
      const latest = send.clientMessageId ? disposition(send.clientMessageId) : undefined
      const prior = send.priorClientMessageIds?.map(disposition) ?? []
      if (
        latest === 'withdrawn' ||
        mobileStructuredReplyTakenOver(latest) ||
        prior.some(mobileStructuredReplyTakenOver)
      ) {
        continue
      }
      // A late rejection unlocks Resume only if no earlier attempt could still have landed.
      const retryable =
        send.paused === 'unconfirmed' &&
        latest === 'rejected' &&
        prior.every((state) => state === 'rejected' || state === 'withdrawn')
      next.push(retryable ? { ...send, paused: 'failed' } : send)
    }
    return next.length === current.length && next.every((send, index) => send === current[index])
      ? current
      : next
  })
}
