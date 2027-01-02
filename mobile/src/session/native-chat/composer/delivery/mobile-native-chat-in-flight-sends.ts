import { useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '#shared/identifiers/non-secure-context-uuid'
import {
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import type { PendingNativeChatFile } from '../attachments/mobile-native-chat-file-attachment'
import type { MobileNativeChatSendOrigin } from '../../transcript/sending/mobile-native-chat-pending-echo'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import { saveMobileNativeChatDraft } from '../drafts/mobile-native-chat-draft-persistence'
import type {
  MobileNativeChatInFlightSend,
  MobileNativeChatSavedFile,
  MobileNativeChatSavedImage
} from '../drafts/mobile-native-chat-saved-drafts'
import type { PendingNativeChatImage } from '../attachments/mobile-native-chat-image-attachment'
import { createListenerSet } from '#shared/collections/listener-set'

// Sends cleared from the box before their outcome was known. `held` marks one a live hold is waiting on;
// the rest came back with the page and wait for their chat to open.
type InFlightEntry = {
  scope: string
  send: MobileNativeChatInFlightSend
  held: boolean
  carriedImages?: readonly PendingNativeChatImage[]
}
const inFlightSends = new Map<string, InFlightEntry>()
// Bumped when saved sends become claimable (a load brought them back or a hold let go).
let savedInFlightVersion = 0
const savedInFlightListeners = createListenerSet()

function notifyClaimable(): void {
  savedInFlightVersion += 1
  savedInFlightListeners.notify()
}

export function useMobileNativeChatSavedInFlightVersion(): number {
  const read = (): number => savedInFlightVersion
  return useSyncExternalStore(savedInFlightListeners.subscribe, read, read)
}

/** Saves the send with the clear that emptied the box, so a kill mid-send cannot lose it. */
export function beginMobileNativeChatInFlightSend(
  origin: MobileNativeChatSendOrigin,
  kind: MobileNativeChatInFlightSend['kind'],
  text: string,
  // A command's restore keeps a lone /clear or /compact and warns instead of saying it is back.
  extra: {
    clientMessageId?: string
    command?: boolean
    skillOrigin?: string | null
    // Its chips (only those this send took); a queued message also brings its own skills and id, so it is saved once.
    intent?: MobileNativeChatSendIntent
  } = {}
): string | null {
  const destination = origin.draftDestination
  if (!destination.active) {
    return null
  }
  const scope = destination.scope
  const inputs = readMobileNativeChatDraftInputs(scope)
  const queued = extra.intent?.queued
  const carried = queued ?? extra.intent?.carried
  const id = queued?.id ?? createUuidV4()
  const targetSelection = extra.intent?.targetSelection ?? queued?.targetSelection
  // A composer send goes back to the box, which can't hold a mode; only a queued one keeps its own.
  const queuedMode = kind === 'structured' && queued ? extra.intent : undefined
  // Only the composer's chips: a queued message's own chips were never in the box.
  const carriedIds = new Set(
    [...(extra.intent?.carried?.images ?? []), ...(extra.intent?.carried?.files ?? [])].map(
      (chip) => chip.id
    )
  )
  inFlightSends.set(id, {
    scope,
    held: true,
    carriedImages: extra.intent?.fromOfflineQueue ? [] : (carried?.images ?? []),
    send: {
      id,
      kind,
      text,
      skills: queued?.skills ?? inputs.skills,
      ...(extra.skillOrigin ? { skillOrigin: extra.skillOrigin } : {}),
      images: (carried?.images ?? []).map(({ path }) => ({ path })),
      files: savedMobileNativeChatFiles(carried?.files ?? []),
      sessionId: origin.pendingKey?.slice(origin.draftKey.length + 1) ?? null,
      ...(extra.clientMessageId === undefined ? {} : { clientMessageId: extra.clientMessageId }),
      ...(extra.command ? { command: true } : {}),
      ...(queued && extra.intent?.fromOfflineQueue ? { fromOfflineQueue: true } : {}),
      ...(queuedMode?.alternate ? { alternate: true } : {}),
      ...(queuedMode?.goal ? { goal: true } : {}),
      normalizedText: origin.normalizedText,
      baselineTailMessageId: origin.boundary.afterMessageId ?? null,
      ...(origin.queuedDuringWorkingEpoch !== undefined ? { queuedDuringWork: true } : {}),
      ...(targetSelection ? { targetSelection } : {})
    }
  })
  if (carriedIds.size > 0) {
    dropCarriedChips(destination, carriedIds)
  } else {
    saveMobileNativeChatDraft(scope, 'immediate')
  }
  return id
}

/** The chat draws it as a message, though it starts like a command. */
export function noteMobileNativeChatInFlightDrawn(id: string | null): void {
  const entry = id ? inFlightSends.get(id) : undefined
  if (entry?.send.command) {
    entry.send = { ...entry.send, drawn: true }
    saveMobileNativeChatDraft(entry.scope, 'immediate')
  }
}

function dropCarriedChips(
  target: MobileNativeChatSendOrigin['draftDestination'],
  carried: ReadonlySet<string>
): void {
  updateMobileNativeChatDraftInputs(target, (inputs) => ({
    ...inputs,
    images: inputs.images.filter((image) => !carried.has(image.id)),
    files: inputs.files.filter((file) => !carried.has(file.id))
  }))
}

/** The outcome is known (sent, refused, or handed back): the saved copy goes. */
export function settleMobileNativeChatInFlightSend(id: string | null): void {
  const entry = id ? inFlightSends.get(id) : undefined
  if (!entry || !id) {
    return
  }
  inFlightSends.delete(id)
  saveMobileNativeChatDraft(entry.scope, 'immediate')
}

export function shouldRestoreMobileNativeChatSendToOfflineQueue(
  send: MobileNativeChatInFlightSend
): boolean {
  return !!(send.fromOfflineQueue || send.targetSelection || send.alternate || send.goal)
}

export function countMobileNativeChatDraftImagesWithRecoverableSends(scope: string): number {
  const { images } = readMobileNativeChatDraftInputs(scope)
  const ids = new Set(images.map((image) => image.id))
  const paths = new Set(images.map((image) => image.path))
  const savedPaths = new Set<string>()
  for (const entry of inFlightSends.values()) {
    const { send, carriedImages } = entry
    if (entry.scope !== scope) {
      continue
    }
    if (carriedImages) {
      for (const { id, path } of carriedImages) {
        ids.add(id)
        paths.add(path)
      }
    } else if (!shouldRestoreMobileNativeChatSendToOfflineQueue(send)) {
      for (const image of send.images) {
        savedPaths.add(image.path)
      }
    }
  }
  for (const path of paths) {
    savedPaths.delete(path)
  }
  return ids.size + savedPaths.size
}

/** Saved sends nobody is waiting on yet; the caller now holds them until it settles or releases them. */
export function claimMobileNativeChatInFlightSends(
  matches: (scope: string, send: MobileNativeChatInFlightSend) => boolean
): MobileNativeChatInFlightSend[] {
  const claimed: MobileNativeChatInFlightSend[] = []
  for (const entry of inFlightSends.values()) {
    if (!entry.held && matches(entry.scope, entry.send)) {
      entry.held = true
      claimed.push(entry.send)
    }
  }
  return claimed
}

export function releaseMobileNativeChatInFlightSends(ids: Iterable<string>): void {
  let released = false
  for (const id of ids) {
    const entry = inFlightSends.get(id)
    if (entry?.held) {
      entry.held = false
      released = true
    }
  }
  // An open chat claims it now rather than at its next mount.
  if (released) {
    notifyClaimable()
  }
}

/** A structured send is known by the id the desktop records it under. */
export function mobileNativeChatInFlightSendIds(clientMessageIds: ReadonlySet<string>): string[] {
  return [...inFlightSends.values()].flatMap(({ send }) =>
    send.clientMessageId !== undefined && clientMessageIds.has(send.clientMessageId)
      ? [send.id]
      : []
  )
}

export function savedMobileNativeChatFiles(
  files: readonly PendingNativeChatFile[]
): MobileNativeChatSavedFile[] {
  return files.flatMap(({ name, mime, byteLength, path }) =>
    path === null ? [] : [{ name, mime, byteLength, path }]
  )
}

// Phone previews die with the page; a restored image chip shows its file name instead.
export function restoredImages(
  images: readonly MobileNativeChatSavedImage[]
): PendingNativeChatImage[] {
  return images.map(({ path }) => ({ id: createUuidV4(), path, previewUri: '' }))
}

export function restoredFiles(
  files: readonly MobileNativeChatSavedFile[]
): PendingNativeChatFile[] {
  return files.map((file) => ({ ...file, id: createUuidV4() }))
}

export function readMobileNativeChatInFlightSend(
  id: string
): Pick<InFlightEntry, 'scope' | 'send' | 'carriedImages'> | null {
  return inFlightSends.get(id) ?? null
}

export function readMobileNativeChatInFlightSendsByScope(): Map<
  string,
  MobileNativeChatInFlightSend[]
> {
  const byScope = new Map<string, MobileNativeChatInFlightSend[]>()
  for (const { scope, send } of inFlightSends.values()) {
    byScope.set(scope, [...(byScope.get(scope) ?? []), send])
  }
  return byScope
}

/** Sends a load brought back; they wait for their chat to open. */
export function registerSavedMobileNativeChatInFlightSends(
  scope: string,
  sends: readonly MobileNativeChatInFlightSend[]
): void {
  const returned = sends.filter((send) => !inFlightSends.has(send.id))
  for (const send of returned) {
    inFlightSends.set(send.id, { scope, send, held: false })
  }
  if (returned.length > 0) {
    notifyClaimable()
  }
}

export function moveMobileNativeChatInFlightSends(from: string, to: string): void {
  for (const entry of inFlightSends.values()) {
    if (entry.scope === from) {
      entry.scope = to
    }
  }
}

/** Follows another page: drops what it settled, unless a live send here still waits on it, and adds what it began. */
export function adoptMobileNativeChatInFlightSends(
  scope: string,
  saved: readonly MobileNativeChatInFlightSend[],
  before: readonly MobileNativeChatInFlightSend[]
): void {
  const settled = before.filter(({ id }) => !saved.some((send) => send.id === id))
  for (const { id } of settled) {
    if (inFlightSends.get(id)?.held === false) {
      inFlightSends.delete(id)
    }
  }
  const begun = saved.filter(({ id }) => !before.some((send) => send.id === id))
  registerSavedMobileNativeChatInFlightSends(scope, begun)
}

export function retireMobileNativeChatInFlightSends(scope: string): void {
  for (const [id, entry] of inFlightSends) {
    if (entry.scope === scope) {
      inFlightSends.delete(id)
    }
  }
}
