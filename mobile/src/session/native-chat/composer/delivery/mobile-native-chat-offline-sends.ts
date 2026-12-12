import { useCallback, useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { PendingNativeChatImage } from '../attachments/mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from '../attachments/mobile-native-chat-file-attachment'
import { saveMobileNativeChatDraft } from '../drafts/mobile-native-chat-draft-persistence'
import {
  localImageCacheOwnerKeyFromScope,
  mobileLocalImageCache
} from '../../../../files/attachments/mobile-local-image-cache'
import {
  restoredFiles,
  restoredImages,
  savedMobileNativeChatFiles,
  savedMobileNativeChatImages
} from './mobile-native-chat-in-flight-sends'
import type {
  MobileNativeChatInFlightSend,
  MobileNativeChatSavedQueuedSend
} from '../drafts/mobile-native-chat-saved-drafts'

/** A message sent while the desktop was out: it waits on the phone and never sat in the composer. */
export type MobileNativeChatOfflineSend = {
  readonly id: string
  /** Send order, kept so messages that come back late line up as they were sent. */
  readonly seq: number
  readonly text: string
  readonly alternate?: true
  readonly goal?: true
  readonly images: readonly PendingNativeChatImage[]
  readonly files: readonly PendingNativeChatFile[]
  readonly skills: readonly AgentJournalSkillRef[]
  readonly skillOrigin: string | null
  /** Set once it may only go on a tap: its send didn't go through, Orca closed, or a cached image expired. */
  readonly paused?: 'failed' | 'closed' | 'missing-image'
  /** On its way: it keeps its place until the send settles, but takes no new action. */
  readonly sending?: true
}

export type MobileNativeChatOfflineSendOutcome = 'sent' | 'failed' | 'missing-image'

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

function discardCachedImages(scope: string, images: readonly PendingNativeChatImage[]): void {
  const ownerKey = localImageCacheOwnerKeyFromScope(scope)
  for (const { cacheId } of images) {
    if (cacheId) {
      void mobileLocalImageCache.remove(cacheId, ownerKey)
    }
  }
}

const imagesOf = (sends: readonly MobileNativeChatOfflineSend[]) => sends.flatMap((s) => s.images)

export function removeMobileNativeChatOfflineSends(
  scope: string,
  ids: readonly string[],
  options?: { readonly discardCache?: boolean }
): void {
  const removed = new Set(ids)
  const dropped =
    options?.discardCache === true
      ? readMobileNativeChatOfflineSends(scope).filter((send) => removed.has(send.id))
      : []
  write(scope, (current) =>
    current.some((send) => removed.has(send.id))
      ? current.filter((send) => !removed.has(send.id))
      : current
  )
  discardCachedImages(scope, imagesOf(dropped))
}

/** Swaps a queued send's images in place, keeping `sending` and every other field mid-drain. */
export function updateMobileNativeChatOfflineSendImages(
  scope: string,
  id: string,
  images: readonly PendingNativeChatImage[]
): void {
  write(scope, (current) =>
    current.some((send) => send.id === id)
      ? current.map((send) => (send.id === id ? { ...send, images } : send))
      : current
  )
}

/** "Send without it": drops a paused message's images that never reached the host and unpauses it. */
export function stripMissingMobileNativeChatOfflineSendImages(
  scope: string,
  id: string
): MobileNativeChatOfflineSend | null {
  const existing = readMobileNativeChatOfflineSends(scope).find((send) => send.id === id)
  if (!existing) {
    return null
  }
  // A later image still kept on the phone stays: the send uploads it first.
  const reached = (image: PendingNativeChatImage) =>
    image.uploadState !== 'missing' && (image.path !== '' || Boolean(image.cacheId))
  const images = existing.images.filter(reached)
  if (existing.text.trim() === '' && images.length === 0 && existing.files.length === 0) {
    return null
  }
  const { paused: _paused, ...rest } = existing
  const next: MobileNativeChatOfflineSend = { ...rest, images }
  write(scope, (current) => current.map((send) => (send.id === id ? next : send)))
  discardCachedImages(
    scope,
    existing.images.filter((image) => !reached(image))
  )
  return next
}

/** Puts a send that didn't go back, paused, in its original place: the ones after it wait behind it. */
export function returnMobileNativeChatOfflineSend(
  scope: string,
  send: MobileNativeChatOfflineSend
): void {
  write(scope, (current) => {
    const rest = current.filter((queued) => queued.id !== send.id)
    const at = rest.findIndex((queued) => queued.seq > send.seq)
    // A late hand-back can land after the send settled; it must not come back still marked sending.
    const { sending: _sending, ...unsent } = send
    const returned: MobileNativeChatOfflineSend = { ...unsent, paused: 'failed' }
    return at === -1 ? [...rest, returned] : [...rest.slice(0, at), returned, ...rest.slice(at)]
  })
}

/** What the chat draft row keeps; a message on its way is saved once, as in flight. */
export function savedMobileNativeChatOfflineSends(
  scope: string,
  inFlight: readonly MobileNativeChatInFlightSend[]
): MobileNativeChatSavedQueuedSend[] {
  return readMobileNativeChatOfflineSends(scope).flatMap((send) => {
    if (inFlight.some((sent) => sent.id === send.id)) {
      return []
    }
    const images = savedMobileNativeChatImages(send.images)
    const files = savedMobileNativeChatFiles(send.files)
    if (send.text === '' && images.length === 0 && files.length === 0) {
      return []
    }
    return [
      {
        text: send.text,
        ...(send.alternate ? { alternate: true as const } : {}),
        ...(send.goal ? { goal: true as const } : {}),
        skills: send.skills,
        skillOrigin: send.skillOrigin,
        images,
        files
      }
    ]
  })
}

export function beginMobileNativeChatOfflineSend(scope: string, id: string): boolean {
  let started = false
  write(scope, (current) => {
    const queued = current.find((send) => send.id === id)
    if (!queued || current.some((send) => send.sending)) {
      return current
    }
    started = true
    return current.map((send) => (send === queued ? { ...send, sending: true as const } : send))
  })
  return started
}

/** A sent message leaves; one that didn't go stays in its place, paused, or just queued when `kept`. */
export function settleMobileNativeChatOfflineSend(
  scope: string,
  id: string,
  outcome: MobileNativeChatOfflineSendOutcome | 'kept'
): void {
  const sent =
    outcome === 'sent' ? readMobileNativeChatOfflineSends(scope).filter((s) => s.id === id) : []
  write(scope, (current) =>
    outcome === 'sent'
      ? current.filter((send) => send.id !== id)
      : current.map(({ sending: _sending, ...send }) =>
          send.id !== id ? send : outcome === 'kept' ? send : { ...send, paused: outcome }
        )
  )
  discardCachedImages(scope, imagesOf(sent))
}

/** Messages saved before Orca closed come back paused: nothing goes out later without a tap. */
export function restoreMobileNativeChatOfflineSends(
  scope: string,
  saved: readonly MobileNativeChatSavedQueuedSend[]
): void {
  write(scope, (current) =>
    current.length > 0 || saved.length === 0
      ? current
      : saved.map((send) => ({
          ...send,
          images: restoredImages(send.images),
          files: restoredFiles(send.files),
          id: createUuidV4(),
          seq: nextSeq++,
          paused: 'closed'
        }))
  )
}

/** A closed tab's queue goes with it, as its draft does. */
export function dropMobileNativeChatOfflineSends(scope: string): void {
  const dropped = readMobileNativeChatOfflineSends(scope)
  write(scope, () => NO_SENDS)
  discardCachedImages(scope, imagesOf(dropped))
}

export function resumeMobileNativeChatOfflineSends(scope: string): void {
  // An expired image waits for "Send without it" or an edit; Resume never sends around it.
  const resumable = (send: MobileNativeChatOfflineSend) =>
    send.paused === 'failed' || send.paused === 'closed'
  write(scope, (current) =>
    current.some(resumable)
      ? current.map((send) => {
          const { paused: _paused, ...rest } = send
          return resumable(send) ? rest : send
        })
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
