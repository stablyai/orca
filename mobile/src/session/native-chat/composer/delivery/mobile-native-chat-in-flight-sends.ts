import { useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import {
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import { consumeMobileNativeChatDraftAnnotations } from '../annotations/mobile-native-chat-draft-annotations'
import type { MobileNativeChatDraftAnnotation } from '../annotations/mobile-native-chat-annotations'
import { saveMobileNativeChatAnnotations } from '../annotations/mobile-native-chat-annotations-persistence'
import type { MobileNativeChatSavedInFlightAnnotation } from '../annotations/mobile-native-chat-saved-annotations'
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

// Sends cleared from the box before their outcome was known. `held` marks one a live hold is waiting on;
// the rest came back with the page and wait for their chat to open.
type InFlightEntry = {
  scope: string
  send: MobileNativeChatInFlightSend
  held: boolean
  // Chip ids this send took; a sent send drops them in the same write that forgets it.
  carriedIds?: ReadonlySet<string>
  carriedAnnotations?: readonly MobileNativeChatDraftAnnotation[]
}
const inFlightSends = new Map<string, InFlightEntry>()
// Holds in-flight annotation metadata when the annotations row loads ahead of the main draft row.
const pendingInFlightAnnotations = new Map<
  string,
  { scope: string; entry: MobileNativeChatSavedInFlightAnnotation }
>()
// Bumped when saved sends become claimable (a load brought them back or a hold let go).
let savedInFlightVersion = 0
const savedInFlightListeners = new Set<() => void>()

function subscribeSavedInFlight(listener: () => void): () => void {
  savedInFlightListeners.add(listener)
  return () => {
    savedInFlightListeners.delete(listener)
  }
}

function notifyClaimable(): void {
  savedInFlightVersion += 1
  savedInFlightListeners.forEach((listener) => listener())
}

export function useMobileNativeChatSavedInFlightVersion(): number {
  const read = (): number => savedInFlightVersion
  return useSyncExternalStore(subscribeSavedInFlight, read, read)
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
  const carriedAnnotations = queued ? undefined : extra.intent?.annotations
  inFlightSends.set(id, {
    scope,
    held: true,
    // Only the composer's chips: a queued message's own chips were never in the box.
    carriedIds: new Set(
      [...(extra.intent?.carried?.images ?? []), ...(extra.intent?.carried?.files ?? [])].map(
        (chip) => chip.id
      )
    ),
    ...(carriedAnnotations && carriedAnnotations.items.length > 0
      ? { carriedAnnotations: carriedAnnotations.items }
      : {}),
    send: {
      id,
      kind,
      text,
      ...(carriedAnnotations && carriedAnnotations.items.length > 0
        ? {
            composerText: carriedAnnotations.composerText,
            annotations: carriedAnnotations.items
          }
        : {}),
      skills: queued?.skills ?? inputs.skills,
      images: (carried?.images ?? []).map(({ path }) => ({ path })),
      files: savedMobileNativeChatFiles(carried?.files ?? []),
      sessionId: origin.pendingKey?.slice(origin.draftKey.length + 1) ?? null,
      ...(extra.clientMessageId === undefined ? {} : { clientMessageId: extra.clientMessageId }),
      ...(extra.command ? { command: true } : {}),
      normalizedText: origin.normalizedText,
      baselineTailMessageId: origin.boundary.afterMessageId ?? null,
      ...(origin.queuedDuringWorkingEpoch !== undefined ? { queuedDuringWork: true } : {}),
      ...(targetSelection ? { targetSelection } : {})
    }
  })
  saveMobileNativeChatDraft(scope, 'immediate')
  if (carriedAnnotations && carriedAnnotations.items.length > 0) {
    saveMobileNativeChatAnnotations(scope, 'immediate')
  }
  return id
}

/** The outcome is known (sent, refused, or handed back): the saved copy goes. */
export function settleMobileNativeChatInFlightSend(
  id: string | null,
  outcome: 'sent' | 'kept' = 'kept'
): void {
  const entry = id ? inFlightSends.get(id) : undefined
  if (!entry || !id) {
    return
  }
  inFlightSends.delete(id)
  pendingInFlightAnnotations.delete(id)
  const carried = entry.carriedIds
  const carriedAnnotations = entry.carriedAnnotations
  const hadAnnotations =
    (carriedAnnotations?.length ?? 0) > 0 || (entry.send.annotations?.length ?? 0) > 0
  // A sent send's chips leave the box in the same write, so a kill can't bring them back as a draft.
  if (outcome === 'sent' && carried && carried.size > 0) {
    updateMobileNativeChatDraftInputs(entry.scope, (inputs) => ({
      ...inputs,
      images: inputs.images.filter((image) => !carried.has(image.id)),
      files: inputs.files.filter((file) => !carried.has(file.id))
    }))
  }
  if (outcome === 'sent' && carriedAnnotations && carriedAnnotations.length > 0) {
    consumeMobileNativeChatDraftAnnotations(entry.scope, carriedAnnotations)
  }
  saveMobileNativeChatDraft(entry.scope, 'immediate')
  if (hadAnnotations) {
    saveMobileNativeChatAnnotations(entry.scope, 'immediate')
  }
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
): { scope: string; send: MobileNativeChatInFlightSend } | null {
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
    const pending = pendingInFlightAnnotations.get(send.id)
    if (pending && pending.scope === scope) {
      pendingInFlightAnnotations.delete(send.id)
      inFlightSends.set(send.id, {
        scope,
        held: false,
        carriedAnnotations: pending.entry.annotations,
        send: {
          ...send,
          composerText: pending.entry.composerText,
          annotations: pending.entry.annotations
        }
      })
    } else {
      inFlightSends.set(send.id, { scope, send, held: false })
    }
  }
  if (returned.length > 0) {
    notifyClaimable()
  }
}

/** Attaches in-flight annotation metadata loaded from the isolated annotations slot. */
export function hydrateSavedMobileNativeChatInFlightAnnotations(
  scope: string,
  entries: readonly MobileNativeChatSavedInFlightAnnotation[]
): void {
  for (const entry of entries) {
    const existing = inFlightSends.get(entry.id)
    if (existing && existing.scope === scope) {
      existing.send = {
        ...existing.send,
        composerText: entry.composerText,
        annotations: entry.annotations
      }
      existing.carriedAnnotations = entry.annotations
    } else if (!existing) {
      pendingInFlightAnnotations.set(entry.id, { scope, entry })
    }
  }
}

export function readMobileNativeChatInFlightAnnotationsByScope(): Map<
  string,
  MobileNativeChatSavedInFlightAnnotation[]
> {
  const byScope = new Map<string, MobileNativeChatSavedInFlightAnnotation[]>()
  for (const { scope, send } of inFlightSends.values()) {
    if (!send.annotations?.length) {
      continue
    }
    byScope.set(scope, [
      ...(byScope.get(scope) ?? []),
      { id: send.id, composerText: send.composerText ?? '', annotations: send.annotations }
    ])
  }
  for (const { scope, entry } of pendingInFlightAnnotations.values()) {
    const list = byScope.get(scope) ?? []
    if (!list.some((item) => item.id === entry.id)) {
      byScope.set(scope, [...list, entry])
    }
  }
  return byScope
}

export function retireMobileNativeChatInFlightSends(scope: string): void {
  for (const [id, entry] of inFlightSends) {
    if (entry.scope === scope) {
      inFlightSends.delete(id)
    }
  }
  for (const [id, entry] of pendingInFlightAnnotations) {
    if (entry.scope === scope) {
      pendingInFlightAnnotations.delete(id)
    }
  }
}
