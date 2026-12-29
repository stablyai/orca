import { useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import {
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import type { PendingNativeChatImage } from '../attachments/mobile-native-chat-image-attachment'
import type { MobileNativeChatSendOrigin } from '../../transcript/sending/mobile-native-chat-pending-echo'
import type { MobileNativeChatSendIntent } from './mobile-native-chat-send'
import { saveMobileNativeChatDraft } from '../drafts/mobile-native-chat-draft-persistence'
import { savedMobileNativeChatFiles } from '../drafts/mobile-native-chat-saved-payloads'
import type { MobileNativeChatInFlightSend } from '../drafts/mobile-native-chat-saved-drafts'
import {
  readMobileNativeChatOfflineSends,
  removeMobileNativeChatOfflineSends,
  settleMobileNativeChatOfflineSend
} from './mobile-native-chat-offline-sends'
import { nextMobileNativeChatOfflineSendSeq } from './mobile-native-chat-offline-queue'
import { createListenerSet } from '../../../../../../src/shared/collections/listener-set'

// Sends cleared from the box before their outcome was known. `held` marks one a live hold is waiting on;
// the rest came back with the page and wait for their chat to open.
type InFlightEntry = {
  scope: string
  send: MobileNativeChatInFlightSend
  held: boolean
  // Chip ids this send took; a sent send drops them in the same write that forgets it.
  carriedIds?: ReadonlySet<string>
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

export {
  restoredFiles,
  restoredImages,
  savedMobileNativeChatFiles
} from '../drafts/mobile-native-chat-saved-payloads'

export function useMobileNativeChatSavedInFlightVersion(): number {
  const read = (): number => savedInFlightVersion
  return useSyncExternalStore(savedInFlightListeners.subscribe, read, read)
}

type BeginInFlightSendExtra = {
  clientMessageId?: string
  command?: boolean
  // Its chips (only those this send took); a queued message also brings its own skills and id, so it is saved once.
  intent?: MobileNativeChatSendIntent
}

function queuedPriorClientMessageIds(
  kind: MobileNativeChatInFlightSend['kind'],
  queued: NonNullable<MobileNativeChatSendIntent['queued']> | undefined
): string[] {
  if (kind !== 'structured' || !queued?.sessionId) {
    return []
  }
  return [
    ...(queued.priorClientMessageIds ?? []),
    ...(queued.clientMessageId ? [queued.clientMessageId] : [])
  ]
}

function replySourceField(
  sources: readonly (string | undefined)[]
): Pick<MobileNativeChatInFlightSend, 'replySourceMessageId'> {
  const source = sources.find((value) => value !== undefined && value !== '')
  return source ? { replySourceMessageId: source } : {}
}

function inFlightQueueSequence(
  queued: NonNullable<MobileNativeChatSendIntent['queued']> | undefined,
  reply: boolean
): Pick<MobileNativeChatInFlightSend, 'queueSequence'> {
  if (queued?.sessionId && queued.seq !== undefined) {
    return { queueSequence: queued.seq }
  }
  return reply ? { queueSequence: nextMobileNativeChatOfflineSendSeq() } : {}
}

function buildInFlightSendEntry(args: {
  origin: MobileNativeChatSendOrigin
  kind: MobileNativeChatInFlightSend['kind']
  text: string
  inputs: ReturnType<typeof readMobileNativeChatDraftInputs>
  extra: BeginInFlightSendExtra
  queued: NonNullable<MobileNativeChatSendIntent['queued']> | undefined
  id: string
  reply: boolean
}): InFlightEntry {
  const { origin, kind, text, inputs, extra, queued, id, reply } = args
  const carried = queued ?? extra.intent?.carried
  const priorClientMessageIds = queuedPriorClientMessageIds(kind, queued)
  const targetSelection = extra.intent?.targetSelection ?? queued?.targetSelection
  // A composer send goes back to the box, which can't hold a mode; only a queued one keeps its own.
  const queuedMode = kind === 'structured' && queued ? extra.intent : undefined
  // Only the composer's chips: a queued message's own chips were never in the box.
  const carriedIds = new Set(
    [...(extra.intent?.carried?.images ?? []), ...(extra.intent?.carried?.files ?? [])].map(
      (chip) => chip.id
    )
  )
  return {
    scope: origin.draftDestination.scope,
    held: true,
    carriedIds,
    carriedImages: extra.intent?.carried?.images ?? [],
    send: {
      id,
      kind,
      text,
      skills: queued?.skills ?? inputs.skills,
      images: (carried?.images ?? []).map(({ path }) => ({ path })),
      files: savedMobileNativeChatFiles(carried?.files ?? []),
      sessionId: queued?.sessionId ?? origin.pendingKey?.slice(origin.draftKey.length + 1) ?? null,
      ...(extra.clientMessageId === undefined ? {} : { clientMessageId: extra.clientMessageId }),
      ...(priorClientMessageIds.length ? { priorClientMessageIds } : {}),
      ...(extra.command ? { command: true } : {}),
      ...(reply ? { reply: true, previouslyUnconfirmed: queued?.paused === 'unconfirmed' } : {}),
      ...replySourceField([
        queued?.replySourceMessageId,
        extra.intent?.replySourceMessageId,
        origin.replySourceMessageId
      ]),
      ...inFlightQueueSequence(queued, reply),
      ...(queuedMode?.alternate ? { alternate: true } : {}),
      ...(queuedMode?.goal ? { goal: true } : {}),
      normalizedText: origin.normalizedText,
      baselineTailMessageId: origin.boundary.afterMessageId ?? null,
      ...(origin.queuedDuringWorkingEpoch !== undefined ? { queuedDuringWork: true } : {}),
      ...(targetSelection ? { targetSelection } : {})
    }
  }
}

/** Saves the send with the clear that emptied the box, so a kill mid-send cannot lose it. */
export function beginMobileNativeChatInFlightSend(
  origin: MobileNativeChatSendOrigin,
  kind: MobileNativeChatInFlightSend['kind'],
  text: string,
  // A command's restore keeps a lone /clear or /compact and warns instead of saying it is back.
  extra: BeginInFlightSendExtra = {}
): string | null {
  const destination = origin.draftDestination
  if (!destination.active) {
    return null
  }
  const scope = destination.scope
  const queued = extra.intent?.queued
  const id = queued?.id ?? createUuidV4()
  const reply = !!queued?.sessionId || extra.intent?.originalReplyDraft !== undefined
  const entry = buildInFlightSendEntry({
    origin,
    kind,
    text,
    inputs: readMobileNativeChatDraftInputs(scope),
    extra,
    queued,
    id,
    reply
  })
  inFlightSends.set(id, entry)
  const carriedIds = entry.carriedIds
  if (kind === 'structured' && carriedIds?.size) {
    dropCarriedChips(destination, carriedIds)
  } else {
    saveMobileNativeChatDraft(scope, 'immediate')
  }
  return id
}

function dropCarriedChips(
  target: string | MobileNativeChatSendOrigin['draftDestination'],
  carried: ReadonlySet<string>
): void {
  updateMobileNativeChatDraftInputs(target, (inputs) => ({
    ...inputs,
    images: inputs.images.filter((image) => !carried.has(image.id)),
    files: inputs.files.filter((file) => !carried.has(file.id))
  }))
}

/** The outcome is known (sent, refused, or handed back): the saved copy goes. */
export function settleMobileNativeChatInFlightSend(
  id: string | null,
  outcome: 'sent' | 'kept' | 'returned' | 'observed' = 'kept'
): void {
  const entry = id ? inFlightSends.get(id) : undefined
  if (!entry || !id) {
    return
  }
  inFlightSends.delete(id)
  const carried = entry.carriedIds
  const sent = outcome === 'sent' || entry.send.priorAttemptAccepted
  // A sent send's chips leave the box in the same write, so a kill can't bring them back as a draft.
  if ((sent || outcome === 'returned') && carried && carried.size > 0) {
    dropCarriedChips(entry.scope, carried)
  }
  if ((sent || outcome === 'observed') && entry.send.reply) {
    removeMobileNativeChatOfflineSends(entry.scope, [id])
  }
  saveMobileNativeChatDraft(entry.scope, 'immediate')
}

export function settleRecordedMobileNativeChatSend(id: string): void {
  const entry = readMobileNativeChatInFlightSend(id)
  if (entry && !entry.send.reply) {
    settleMobileNativeChatOfflineSend(entry.scope, id, true)
  }
  settleMobileNativeChatInFlightSend(id, entry?.send.reply ? 'sent' : 'kept')
}

/** Remember an older acceptance while the active retry waits for its own outcome. */
export function recordMobileNativeChatPriorReplyAcceptance(
  scope: string,
  sessionId: string,
  accepted: (clientMessageId: string) => boolean
): void {
  let changed = false
  for (const entry of inFlightSends.values()) {
    const { send } = entry
    if (
      entry.scope === scope &&
      send.sessionId === sessionId &&
      send.kind === 'structured' &&
      send.reply &&
      !send.priorAttemptAccepted &&
      send.priorClientMessageIds?.some(accepted)
    ) {
      entry.send = { ...send, priorAttemptAccepted: true }
      changed = true
    }
  }
  if (changed) {
    saveMobileNativeChatDraft(scope, 'immediate')
  }
}

export function countMobileNativeChatDraftImagesWithRecoverableSends(scope: string): number {
  const { images } = readMobileNativeChatDraftInputs(scope)
  const ids = new Set(images.map((image) => image.id))
  const paths = new Set(images.map((image) => image.path))
  const savedPaths = new Set<string>()
  for (const entry of inFlightSends.values()) {
    const { send, carriedImages } = entry
    if (entry.scope !== scope || send.kind !== 'structured') {
      continue
    }
    if (carriedImages) {
      for (const { id, path } of carriedImages) {
        ids.add(id)
        paths.add(path)
      }
    } else if (!send.targetSelection && !send.alternate && !send.goal) {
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
    send.kind === 'structured' && clientMessageIds.has(send.clientMessageId ?? send.id)
      ? [send.id]
      : []
  )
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
    const placeholder = send.reply
      ? readMobileNativeChatOfflineSends(scope).find(({ id }) => id === send.id)
      : undefined
    // The placeholder and the backlog have been renumbered together on restore.
    const saved = placeholder ? { ...send, queueSequence: placeholder.seq } : send
    byScope.set(scope, [...(byScope.get(scope) ?? []), saved])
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

export function retireMobileNativeChatInFlightSends(scope: string): void {
  for (const [id, entry] of inFlightSends) {
    if (entry.scope === scope) {
      inFlightSends.delete(id)
    }
  }
}
