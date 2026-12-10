import { useCallback, useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { PendingNativeChatImage } from '../attachments/mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from '../attachments/mobile-native-chat-file-attachment'
import { mobileNativeChatDraftDestination } from '../drafts/mobile-native-chat-draft-inputs'
import { saveMobileNativeChatDraft } from '../drafts/mobile-native-chat-draft-persistence'
import {
  restoredFiles,
  restoredImages,
  savedMobileNativeChatFiles,
  type MobileNativeChatInFlightSend,
  type MobileNativeChatSavedQueuedSend
} from '../drafts/mobile-native-chat-saved-drafts'

/** A message sent while the desktop was out: it waits on the phone and never sat in the composer. */
export type MobileNativeChatOfflineSend = {
  readonly id: string
  /** Send order, kept so messages that come back late line up as they were sent. */
  readonly seq: number
  readonly text: string
  /** A returned reply is tied to the session whose transcript supplied its quote. */
  readonly sessionId?: string
  /** The most recent structured operation whose acceptance can retire this returned reply. */
  readonly clientMessageId?: string
  readonly priorClientMessageIds?: readonly string[]
  readonly alternate?: true
  readonly goal?: true
  readonly images: readonly PendingNativeChatImage[]
  readonly files: readonly PendingNativeChatFile[]
  readonly skills: readonly AgentJournalSkillRef[]
  readonly skillOrigin: string | null
  /** Set once it may only go on a tap: its send didn't go through, or Orca closed before it went. */
  readonly paused?: 'failed' | 'closed' | 'unconfirmed'
  /** On its way: it keeps its place until the send settles, but takes no new action. */
  readonly sending?: true
}

const NO_SENDS: readonly MobileNativeChatOfflineSend[] = []
const queues = new Map<string, readonly MobileNativeChatOfflineSend[]>()
const listeners = new Set<() => void>()
let nextSeq = 0

function write(
  scope: string,
  update: (
    current: readonly MobileNativeChatOfflineSend[]
  ) => readonly MobileNativeChatOfflineSend[]
): void {
  const current = queues.get(scope) ?? NO_SENDS
  const next = update(current)
  if (next === current) {
    return
  }
  if (next.length === 0) {
    queues.delete(scope)
  } else {
    queues.set(scope, next)
  }
  listeners.forEach((listener) => listener())
  // Saved with the tab's chat draft, so a message queued before a kill comes back.
  saveMobileNativeChatDraft(scope, 'immediate')
}

export function mobileNativeChatOfflineSendScopes(): string[] {
  return [...queues.keys()]
}

export function readMobileNativeChatOfflineSends(
  scope: string | null
): readonly MobileNativeChatOfflineSend[] {
  return scope ? (queues.get(scope) ?? NO_SENDS) : NO_SENDS
}

export function queueMobileNativeChatOfflineSend(
  scope: string,
  send: Omit<MobileNativeChatOfflineSend, 'id' | 'seq'>
): void {
  write(scope, (current) => [...current, { ...send, id: createUuidV4(), seq: nextSeq++ }])
}

function restoredReply(
  send: MobileNativeChatInFlightSend,
  seq: number
): MobileNativeChatOfflineSend {
  return {
    id: send.id,
    seq,
    text: send.text,
    alternate: send.alternate,
    sessionId: send.sessionId ?? undefined,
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
  write(scope, (current) => {
    const existing = current.find((queued) => queued.id === send.id)
    const { sending: _sending, ...reply } = existing ?? restoredReply(send, nextSeq++)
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
      : [...current, returned]
  })
}

export function removeMobileNativeChatOfflineSends(scope: string, ids: readonly string[]): void {
  const removed = new Set(ids)
  write(scope, (current) =>
    current.some((send) => removed.has(send.id))
      ? current.filter((send) => !removed.has(send.id))
      : current
  )
}

export function settleAcceptedMobileNativeChatReplies(
  scope: string,
  sessionId: string,
  accepted: (clientMessageId: string) => boolean
): void {
  write(scope, (current) => {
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

/** Puts a send that didn't go back, paused, in its original place: the ones after it wait behind it. */
export function returnMobileNativeChatOfflineSend(
  scope: string,
  send: MobileNativeChatOfflineSend
): void {
  write(scope, (current) => {
    const rest = current.filter((queued) => queued.id !== send.id)
    const at = rest.findIndex((queued) => queued.seq > send.seq)
    const returned = {
      ...send,
      paused: send.sessionId ? ('unconfirmed' as const) : ('failed' as const)
    }
    return at === -1 ? [...rest, returned] : [...rest.slice(0, at), returned, ...rest.slice(at)]
  })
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
            skills: send.skills,
            skillOrigin: send.skillOrigin,
            images: send.images.map(({ path }) => ({ path })),
            files: savedMobileNativeChatFiles(send.files)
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

export function beginMobileNativeChatOfflineSend(scope: string, id: string): boolean {
  let started = false
  write(scope, (current) => {
    const queued = current.find((send) => send.id === id)
    if (!queued || !canBeginMobileNativeChatOfflineSend(current, queued)) {
      return current
    }
    started = true
    return current.map((send) => (send === queued ? { ...send, sending: true as const } : send))
  })
  return started
}

/** A sent message leaves; one that didn't go stays in its place, paused. */
export function settleMobileNativeChatOfflineSend(scope: string, id: string, sent: boolean): void {
  write(scope, (current) =>
    sent
      ? current.filter((send) => send.id !== id)
      : current.map((send) => {
          if (send.id !== id) {
            return send
          }
          const { sending: _sending, ...rest } = send
          return { ...rest, paused: send.paused === 'unconfirmed' ? 'unconfirmed' : 'failed' }
        })
  )
}

/** Messages saved before Orca closed come back paused: nothing goes out later without a tap. */
export function restoreMobileNativeChatOfflineSends(
  scope: string,
  saved: readonly MobileNativeChatSavedQueuedSend[],
  inFlight: readonly MobileNativeChatInFlightSend[] = []
): void {
  write(scope, (current) => {
    if (current.length > 0) {
      return current
    }
    // Earlier marked sends had no stored position; keep them ahead of the saved backlog.
    const replies = inFlight.filter((send) => send.reply && send.sessionId)
    const entries: MobileNativeChatOfflineSend[] = replies.map((send, index) => ({
      ...restoredReply(send, send.queueSequence ?? index - replies.length),
      sending: true
    }))
    for (const send of saved) {
      entries.push({
        ...send,
        images: restoredImages(send.images),
        files: restoredFiles(send.files),
        id: createUuidV4(),
        seq: send.seq ?? nextSeq++,
        paused:
          send.unconfirmed || (send.sessionId && send.seq === undefined) ? 'unconfirmed' : 'closed'
      })
    }
    return entries.length > 0
      ? entries
          .sort((left, right) => left.seq - right.seq)
          .map((send) => ({ ...send, seq: nextSeq++ }))
      : current
  })
}

/** A closed tab's queue goes with it, as its draft does. */
export function dropMobileNativeChatOfflineSends(scope: string): void {
  write(scope, () => NO_SENDS)
}

export function resumeMobileNativeChatOfflineSends(scope: string, sessionId?: string | null): void {
  const canResume = (send: MobileNativeChatOfflineSend) =>
    send.paused &&
    send.paused !== 'unconfirmed' &&
    (!send.sessionId || send.sessionId === sessionId)
  write(scope, (current) =>
    current.some(canResume)
      ? current.map((send) => (canResume(send) ? { ...send, paused: undefined } : send))
      : current
  )
}

export function useMobileNativeChatOfflineSends(
  scope: string | null
): readonly MobileNativeChatOfflineSend[] {
  const subscribe = useCallback((listener: () => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [])
  return useSyncExternalStore(subscribe, () => readMobileNativeChatOfflineSends(scope))
}
