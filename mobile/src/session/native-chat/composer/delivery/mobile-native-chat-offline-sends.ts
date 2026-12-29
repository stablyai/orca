import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import {
  readMobileNativeChatOfflineSends,
  updateMobileNativeChatOfflineQueue,
  type MobileNativeChatOfflineSend
} from './mobile-native-chat-offline-queue'
import { restoredMobileNativeChatReply } from './mobile-native-chat-offline-replies'
import {
  restoredFiles,
  restoredImages,
  savedMobileNativeChatFiles
} from '../drafts/mobile-native-chat-saved-payloads'
import type {
  MobileNativeChatInFlightSend,
  MobileNativeChatSavedQueuedSend
} from '../drafts/mobile-native-chat-saved-drafts'

export {
  mobileNativeChatOfflineSendScopes,
  queueMobileNativeChatOfflineSend,
  readMobileNativeChatOfflineSends,
  useMobileNativeChatOfflineSends,
  type MobileNativeChatOfflineSend
} from './mobile-native-chat-offline-queue'
export {
  queueReturnedMobileNativeChatReply,
  settleRecordedMobileNativeChatReplies
} from './mobile-native-chat-offline-replies'

export function removeMobileNativeChatOfflineSends(scope: string, ids: readonly string[]): void {
  const removed = new Set(ids)
  updateMobileNativeChatOfflineQueue(scope, (current) =>
    current.some((send) => removed.has(send.id))
      ? current.filter((send) => !removed.has(send.id))
      : current
  )
}

export function returnMobileNativeChatOfflineSend(
  scope: string,
  send: MobileNativeChatOfflineSend
): void {
  updateMobileNativeChatOfflineQueue(scope, (current) => {
    const rest = current.filter((queued) => queued.id !== send.id)
    const at = rest.findIndex((queued) => queued.seq > send.seq)
    const returned = {
      ...send,
      paused: send.sessionId ? ('unconfirmed' as const) : ('failed' as const)
    }
    return at === -1 ? [...rest, returned] : [...rest.slice(0, at), returned, ...rest.slice(at)]
  })
}

export function returnMobileNativeChatInFlightToOfflineQueue(
  scope: string,
  active: boolean,
  {
    id,
    text,
    skills,
    images,
    files,
    targetSelection,
    alternate,
    goal,
    replySourceMessageId
  }: MobileNativeChatInFlightSend
): boolean {
  if (active && readMobileNativeChatOfflineSends(scope).some((send) => send.id === id)) {
    // A remount can reclaim the saved send while its original queue row is still in memory.
    settleMobileNativeChatOfflineSend(scope, id, false)
    return true
  }
  if (!targetSelection && !alternate && !goal) {
    return false
  }
  if (active) {
    // Ahead of everything queued, restored saved messages included: it left before any of them.
    returnMobileNativeChatOfflineSend(scope, {
      id,
      seq: Number.NEGATIVE_INFINITY,
      text,
      skills,
      skillOrigin: null,
      images: restoredImages(images),
      files: restoredFiles(files),
      ...(targetSelection ? { targetSelection } : {}),
      ...(replySourceMessageId ? { replySourceMessageId } : {}),
      ...(alternate ? { alternate } : {}),
      ...(goal ? { goal } : {})
    })
  }
  return true
}

/** What the chat draft row keeps; a message on its way is saved once, as in flight. */
export function savedMobileNativeChatOfflineSends(
  scope: string,
  inFlight: readonly MobileNativeChatInFlightSend[]
): MobileNativeChatSavedQueuedSend[] {
  return readMobileNativeChatOfflineSends(scope).flatMap((send) =>
    inFlight.some((sent) => sent.id === send.id)
      ? []
      : [
          {
            text: send.text,
            seq: send.seq,
            ...(send.sessionId ? { sessionId: send.sessionId } : {}),
            ...(send.clientMessageId ? { clientMessageId: send.clientMessageId } : {}),
            ...(send.priorClientMessageIds
              ? { priorClientMessageIds: send.priorClientMessageIds }
              : {}),
            ...(send.paused === 'unconfirmed' ? { unconfirmed: true as const } : {}),
            ...(send.alternate ? { alternate: true as const } : {}),
            ...(send.goal ? { goal: true as const } : {}),
            ...(send.replySourceMessageId
              ? { replySourceMessageId: send.replySourceMessageId }
              : {}),
            skills: send.skills,
            skillOrigin: send.skillOrigin,
            images: send.images.map(({ path }) => ({ path })),
            files: savedMobileNativeChatFiles(send.files),
            ...(send.targetSelection ? { targetSelection: send.targetSelection } : {})
          }
        ]
  )
}

export function canBeginMobileNativeChatOfflineSend(
  current: readonly MobileNativeChatOfflineSend[],
  queued: MobileNativeChatOfflineSend
): boolean {
  return !current.some(
    (send) =>
      (send.sending &&
        (!send.sessionId || !queued.sessionId || send.sessionId === queued.sessionId)) ||
      (send.sessionId && send.sessionId === queued.sessionId && send.seq < queued.seq)
  )
}

export function beginMobileNativeChatOfflineEdit(
  scope: string,
  id: string,
  editKey: string
): MobileNativeChatOfflineSend | undefined {
  const sends = readMobileNativeChatOfflineSends(scope)
  const queued = sends.find((send) => send.id === id)
  if (
    !queued ||
    queued.sending ||
    queued.goal ||
    queued.sessionId ||
    sends.some((send) => send.editKey)
  ) {
    return undefined
  }
  updateMobileNativeChatOfflineQueue(
    scope,
    (current) => current.map((send) => (send === queued ? { ...send, editKey } : send)),
    false
  )
  return queued
}

type OfflineEditBody = Pick<
  MobileNativeChatOfflineSend,
  'text' | 'images' | 'files' | 'skills' | 'skillOrigin'
>

export function finishMobileNativeChatOfflineEdit(
  scope: string,
  editKey: string,
  body: OfflineEditBody | undefined,
  outcome: 'cancel' | 'leave' | 'save'
): boolean {
  const queued = readMobileNativeChatOfflineSends(scope).find((send) => send.editKey === editKey)
  if (!queued) {
    return false
  }
  const { editKey: _editKey, ...send } = queued
  const paused =
    outcome === 'save'
      ? send.paused === 'edit'
        ? undefined
        : send.paused
      : outcome === 'leave' && !body
        ? (send.paused ?? ('edit' as const))
        : send.paused
  updateMobileNativeChatOfflineQueue(
    scope,
    (current) =>
      current.map((row) => {
        if (row !== queued) {
          return row
        }
        const { paused: _paused, ...next } = { ...send, ...body }
        return paused ? { ...next, paused } : next
      }),
    body !== undefined
  )
  return true
}

export function beginMobileNativeChatOfflineSend(
  scope: string,
  id: string,
  manual: boolean
): MobileNativeChatOfflineSend | undefined {
  const sends = readMobileNativeChatOfflineSends(scope)
  const queued = sends.find((send) => send.id === id)
  if (
    !queued ||
    queued.editKey ||
    (!manual && queued.paused) ||
    !canBeginMobileNativeChatOfflineSend(sends, queued)
  ) {
    return undefined
  }
  updateMobileNativeChatOfflineQueue(scope, (current) =>
    current.map((send) => (send === queued ? { ...send, sending: true as const } : send))
  )
  return queued
}

/** A sent message leaves; one that didn't go stays in its place, paused. */
export function settleMobileNativeChatOfflineSend(scope: string, id: string, sent: boolean): void {
  updateMobileNativeChatOfflineQueue(scope, (current) => {
    const queued = current.find((send) => send.id === id)
    if (!queued) {
      return current
    }
    if (sent) {
      return current.filter((send) => send !== queued)
    }
    const { sending: _sending, ...failed } = queued
    return current.map((send) =>
      send === queued
        ? { ...failed, paused: queued.paused === 'unconfirmed' ? 'unconfirmed' : 'failed' }
        : send
    )
  })
}

/** Messages saved before Orca closed come back paused: nothing goes out later without a tap. */
export function restoreMobileNativeChatOfflineSends(
  scope: string,
  saved: readonly MobileNativeChatSavedQueuedSend[],
  inFlight: readonly MobileNativeChatInFlightSend[] = []
): void {
  updateMobileNativeChatOfflineQueue(scope, (current) => {
    const replies = inFlight.filter(
      (send) => send.reply && send.sessionId && !current.some((queued) => queued.id === send.id)
    )
    if (saved.length === 0 && replies.length === 0) {
      return current
    }
    const restored: { send: MobileNativeChatOfflineSend; order: number }[] = replies.map(
      (send, index) => {
        const order = send.queueSequence ?? index - replies.length
        return {
          send: { ...restoredMobileNativeChatReply(send, 0), sending: true as const },
          order
        }
      }
    )
    for (const [index, send] of saved.entries()) {
      restored.push({
        send: {
          ...send,
          images: restoredImages(send.images),
          files: restoredFiles(send.files),
          id: createUuidV4(),
          seq: 0,
          paused:
            send.unconfirmed || (send.sessionId && send.seq === undefined)
              ? 'unconfirmed'
              : 'closed'
        },
        order: send.seq ?? Number.MAX_SAFE_INTEGER / 2 + index
      })
    }
    restored.sort((left, right) => left.order - right.order)
    // Live sends start at zero, even in a reopened tab this queue may move to.
    const first = Math.min(0, ...current.map((send) => send.seq).filter(Number.isFinite))
    const entries = restored.map(({ send }, index) => ({
      ...send,
      seq: first - restored.length + index
    }))
    return [...entries, ...current].sort((left, right) => left.seq - right.seq)
  })
}

/** The messages keep their ids, so one on its way still settles once. */
export function moveMobileNativeChatOfflineSends(from: string, to: string): void {
  const moved = readMobileNativeChatOfflineSends(from)
  if (moved.length > 0) {
    updateMobileNativeChatOfflineQueue(from, () => [])
    updateMobileNativeChatOfflineQueue(to, (current) =>
      [...current, ...moved].sort((a, b) => a.seq - b.seq)
    )
  }
}

/** A closed tab's queue goes with it, as its draft does. */
export function dropMobileNativeChatOfflineSends(scope: string): void {
  updateMobileNativeChatOfflineQueue(scope, () => [])
}

export function resumeMobileNativeChatOfflineSends(scope: string, sessionId?: string | null): void {
  const canResume = (send: MobileNativeChatOfflineSend) =>
    send.paused &&
    send.paused !== 'unconfirmed' &&
    (!send.sessionId || send.sessionId === sessionId)
  updateMobileNativeChatOfflineQueue(scope, (current) =>
    current.some(canResume)
      ? current.map((send) => (canResume(send) ? { ...send, paused: undefined } : send))
      : current
  )
}
