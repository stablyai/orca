import { useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '#shared/identifiers/non-secure-context-uuid'
import type { AgentJournalSkillRef } from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionTargetSelection } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { PendingNativeChatImage } from '../attachments/mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from '../attachments/mobile-native-chat-file-attachment'
import { saveMobileNativeChatDraft } from '../drafts/mobile-native-chat-draft-persistence'
import {
  restoredFiles,
  restoredImages,
  savedMobileNativeChatFiles,
  shouldRestoreMobileNativeChatSendToOfflineQueue
} from './mobile-native-chat-in-flight-sends'
import { queuedSendIdStands, standingQueuedSendId } from './mobile-native-chat-queued-send-id'
import type {
  MobileNativeChatInFlightSend,
  MobileNativeChatQueuedPause,
  MobileNativeChatSavedQueuedSend
} from '../drafts/mobile-native-chat-saved-drafts'
import { createListenerSet } from '#shared/collections/listener-set'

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
  readonly targetSelection?: StructuredAgentSessionTargetSelection
  /** What it is sent under; gone once a try failed, so the next one isn't answered with that failure. */
  readonly clientMessageId?: string
  /** Set once it may only go on a tap. */
  readonly paused?: MobileNativeChatQueuedPause
  /** A restart's history prompt, which the person chose for the agent it starts: a gone agent never pauses it. */
  readonly restartHistory?: true
  /** On its way: it keeps its place until the send settles, but takes no new action. */
  readonly sending?: true
  readonly editKey?: string
}

const NO_SENDS: readonly MobileNativeChatOfflineSend[] = []
const queues = new Map<string, readonly MobileNativeChatOfflineSend[]>()
const listeners = createListenerSet()
let nextSeq = 0

function write(
  scope: string,
  update: (
    current: readonly MobileNativeChatOfflineSend[]
  ) => readonly MobileNativeChatOfflineSend[],
  persist = true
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
  listeners.notify()
  // Saved with the tab's chat draft, so a message queued before a kill comes back.
  if (persist) {
    saveMobileNativeChatDraft(scope, 'immediate')
  }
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
  send: Omit<MobileNativeChatOfflineSend, 'id' | 'seq' | 'editKey' | 'clientMessageId'>
): void {
  write(scope, (current) => [
    ...current,
    {
      ...send,
      id: createUuidV4(),
      seq: nextSeq++,
      clientMessageId: standingQueuedSendId(undefined)
    }
  ])
}

/** The computer has these already: Home sent them while the chat was closed. Holds for later loads too, until stopped. */
export function dropRecordedMobileNativeChatOfflineSends(recorded: {
  has: (clientMessageId: string) => boolean
}): () => void {
  const waits = ({ clientMessageId, sending }: MobileNativeChatOfflineSend) =>
    sending || clientMessageId === undefined || !recorded.has(clientMessageId)
  const drop = () => {
    for (const [scope, sends] of queues) {
      if (!sends.every(waits)) {
        write(scope, (current) => current.filter(waits))
      }
    }
  }
  drop()
  return listeners.subscribe(drop)
}

/** Puts a message ahead of everything waiting: a restart's history prompt must reach the new session first. */
export function holdMobileNativeChatSendFirst(scope: string, text: string): string {
  const id = createUuidV4()
  write(scope, (current) => [
    {
      text,
      images: [],
      files: [],
      skills: [],
      skillOrigin: null,
      id,
      // Below every finite seq, so saved messages restored later still line up behind it.
      seq: Number.NEGATIVE_INFINITY,
      restartHistory: true
    },
    ...current
  ])
  return id
}

export function removeMobileNativeChatOfflineSends(scope: string, ids: readonly string[]): void {
  const removed = new Set(ids)
  write(scope, (current) =>
    current.some((send) => removed.has(send.id))
      ? current.filter((send) => !removed.has(send.id))
      : current
  )
}

/** Puts a send that didn't go back, paused, in its original place: the ones after it wait behind it. */
export function returnMobileNativeChatOfflineSend(
  scope: string,
  send: MobileNativeChatOfflineSend
): void {
  write(scope, (current) => {
    const rest = current.filter((queued) => queued.id !== send.id)
    const at = rest.findIndex((queued) => queued.seq > send.seq)
    const { clientMessageId: _tried, ...unsent } = send
    const returned = { ...unsent, paused: 'failed' as const }
    return at === -1 ? [...rest, returned] : [...rest.slice(0, at), returned, ...rest.slice(at)]
  })
}

export function returnMobileNativeChatInFlightToOfflineQueue(
  scope: string,
  active: boolean,
  send: MobileNativeChatInFlightSend
): boolean {
  const { id, text, skills, images, files, targetSelection, alternate, goal } = send
  if (active && readMobileNativeChatOfflineSends(scope).some((send) => send.id === id)) {
    // A remount can reclaim the saved send while its original queue row is still in memory.
    settleMobileNativeChatOfflineSend(scope, id, false)
    return true
  }
  if (!shouldRestoreMobileNativeChatSendToOfflineQueue(send)) {
    return false
  }
  if (active) {
    // Ahead of everything queued, restored saved messages included: it left before any of them.
    returnMobileNativeChatOfflineSend(scope, {
      id,
      seq: Number.NEGATIVE_INFINITY,
      text,
      skills,
      skillOrigin: send.skillOrigin ?? null,
      images: restoredImages(images),
      files: restoredFiles(files),
      ...(targetSelection ? { targetSelection } : {}),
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
            ...(send.clientMessageId ? { clientMessageId: send.clientMessageId } : {}),
            // Home sends what isn't paused, and an open edit is not to go as it was.
            ...(send.paused || send.editKey ? { paused: send.paused ?? 'edit' } : {}),
            ...(send.alternate ? { alternate: true as const } : {}),
            ...(send.goal ? { goal: true as const } : {}),
            skills: send.skills,
            skillOrigin: send.skillOrigin,
            images: send.images.map(({ path }) => ({ path })),
            files: savedMobileNativeChatFiles(send.files),
            ...(send.targetSelection ? { targetSelection: send.targetSelection } : {})
          }
        ]
  )
}

export function beginMobileNativeChatOfflineEdit(
  scope: string,
  id: string,
  editKey: string
): MobileNativeChatOfflineSend | undefined {
  const sends = readMobileNativeChatOfflineSends(scope)
  const queued = sends.find((send) => send.id === id)
  if (!queued || queued.sending || queued.goal || sends.some((send) => send.editKey)) {
    return undefined
  }
  write(scope, (current) => current.map((send) => (send === queued ? { ...send, editKey } : send)))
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
  write(scope, (current) =>
    current.map((row) => {
      if (row !== queued) {
        return row
      }
      const { paused: _paused, clientMessageId, ...next } = { ...send, ...body }
      // Its first words may be with the computer by now, under the old id.
      const id = body ? undefined : clientMessageId
      return { ...next, clientMessageId: standingQueuedSendId(id), ...(paused ? { paused } : {}) }
    })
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
    (!manual && (queued.paused || sends[0] !== queued)) ||
    sends.some((send) => send.sending)
  ) {
    return undefined
  }
  write(scope, (current) =>
    current.map((send) => (send === queued ? { ...send, sending: true as const } : send))
  )
  return queued
}

/** A sent message leaves; one that didn't go stays in its place, paused. */
export function settleMobileNativeChatOfflineSend(scope: string, id: string, sent: boolean): void {
  write(scope, (current) => {
    const queued = current.find((send) => send.id === id)
    if (!queued) {
      return current
    }
    if (sent) {
      return current.filter((send) => send !== queued)
    }
    const { sending: _sending, clientMessageId: _tried, ...failed } = queued
    return current.map((send) =>
      send === queued ? { ...failed, paused: 'failed' as const } : send
    )
  })
}

function restoredSend(send: MobileNativeChatSavedQueuedSend): MobileNativeChatOfflineSend {
  return {
    ...send,
    images: restoredImages(send.images),
    files: restoredFiles(send.files),
    id: createUuidV4(),
    seq: 0,
    ...(send.paused || queuedSendIdStands(send.clientMessageId)
      ? {}
      : { paused: 'closed' as const })
  }
}

/** Messages left with the page go by themselves for a day; after that, not without a tap. */
export function restoreMobileNativeChatOfflineSends(
  scope: string,
  saved: readonly MobileNativeChatSavedQueuedSend[]
): void {
  write(scope, (current) => {
    if (saved.length === 0) {
      return current
    }
    // Live sends start at zero, even in a reopened tab this queue may move to.
    const first = Math.min(0, ...current.map((send) => send.seq).filter(Number.isFinite))
    const restored = saved.map((send, index) => ({
      ...restoredSend(send),
      seq: first - saved.length + index
    }))
    return [...current, ...restored].sort((a, b) => a.seq - b.seq)
  })
}

/** Follows another page through the queue it saved, keeping what was queued, paused or removed here since `before`. */
export function adoptMobileNativeChatOfflineSends(
  scope: string,
  saved: readonly MobileNativeChatSavedQueuedSend[],
  before: readonly MobileNativeChatSavedQueuedSend[]
): void {
  type Named = { readonly clientMessageId?: string; readonly text: string }
  // Each is matched once: two failed messages can say the same with different photos.
  const take = <T extends Named>(sends: T[], { clientMessageId, text }: Named) => {
    const at = sends.findIndex(
      (send) => (send.clientMessageId ?? send.text) === (clientMessageId ?? text)
    )
    return at === -1 ? undefined : sends.splice(at, 1)[0]
  }
  write(scope, (current) => {
    const [here, gone] = [[...current], [...before]]
    const followed = saved.flatMap((send) => {
      const live = take(here, send)
      const was = take(gone, send)
      if (!live) {
        return was ? [] : [restoredSend(send)]
      }
      const own = live.sending || live.editKey || live.paused !== was?.paused
      return [own ? live : { ...live, paused: send.paused }]
    })
    // One going out or being edited here stays until that ends.
    const kept = here.filter((send) => !take(gone, send) || send.sending || send.editKey)
    return [...followed, ...kept].map((send, at, all) => ({ ...send, seq: at - all.length }))
  })
}

/** Its tab was closed, so what still waits goes out only on a tap. */
export function pauseMobileNativeChatOfflineSends(scope: string): void {
  write(scope, (current) =>
    current.map((send) => (send.sending || send.paused ? send : { ...send, paused: 'closed' }))
  )
}

/** The messages keep their ids, so one on its way still settles once. */
export function moveMobileNativeChatOfflineSends(from: string, to: string): void {
  const moved = readMobileNativeChatOfflineSends(from)
  if (moved.length > 0) {
    write(from, () => NO_SENDS)
    write(to, (current) => [...current, ...moved].sort((a, b) => a.seq - b.seq))
  }
}

/** A closed tab's queue goes with it, as its draft does. */
export function dropMobileNativeChatOfflineSends(scope: string): void {
  write(scope, () => NO_SENDS)
}

/** The agent may come back in a new conversation, so what waits for it goes only when the person sends it there. */
/** Only `ids` when given: entries the caller already paused once keep a later Resume or Send. */
export function pauseMobileNativeChatOfflineSendsForGoneAgent(
  scope: string,
  ids?: ReadonlySet<string>
): void {
  const pausable = (send: MobileNativeChatOfflineSend): boolean =>
    !send.paused && !send.sending && !send.restartHistory && (!ids || ids.has(send.id))
  write(scope, (current) =>
    current.some(pausable)
      ? current.map((send) => (pausable(send) ? { ...send, paused: 'agent-gone' as const } : send))
      : current
  )
}

export function resumeMobileNativeChatOfflineSends(scope: string): void {
  write(scope, (current) =>
    current.some((send) => send.paused)
      ? current.map(({ paused: _paused, ...send }) => ({
          ...send,
          clientMessageId: standingQueuedSendId(send.clientMessageId)
        }))
      : current
  )
}

export function useMobileNativeChatOfflineSends(
  scope: string | null
): readonly MobileNativeChatOfflineSend[] {
  return useSyncExternalStore(listeners.subscribe, () => readMobileNativeChatOfflineSends(scope))
}
