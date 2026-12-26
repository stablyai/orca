import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  type MobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import type { MobileNativeChatSendIntent } from '../delivery/mobile-native-chat-send'
import {
  consumeSubmittedMobileAnnotations,
  createMobileNativeChatAnnotation,
  removeMobileNativeChatAnnotation,
  restoreMobileAnnotations,
  updateMobileNativeChatAnnotation,
  type MobileNativeChatDraftAnnotation
} from './mobile-native-chat-annotations'
import {
  clearAnnotationTombstones,
  readDeletedAnnotationIds,
  recordDeletedAnnotationIds
} from './mobile-native-chat-annotation-tombstones'
import {
  moveInFlightSendAnnotations,
  pruneInFlightSendAnnotations,
  readUnsettledInFlightAnnotationIds
} from './mobile-native-chat-in-flight-annotations'

const clearedAnnotationScopes = new Set<string>()

function resolveDestination(
  target: string | MobileNativeChatDraftDestination
): MobileNativeChatDraftDestination {
  return typeof target === 'string' ? mobileNativeChatDraftDestination(target) : target
}

export function retireMobileNativeChatAnnotationTracking(scope: string): void {
  clearAnnotationTombstones(scope)
  clearedAnnotationScopes.delete(scope)
}

export function moveMobileNativeChatDraftAnnotations(from: string, to: string): void {
  moveInFlightSendAnnotations(from, to)
  if (clearedAnnotationScopes.has(from)) {
    clearedAnnotationScopes.add(to)
  }
  recordDeletedAnnotationIds(
    to,
    readDeletedAnnotationIds(from) ?? [],
    readUnsettledInFlightAnnotationIds(to)
  )
  retireMobileNativeChatAnnotationTracking(from)
  restoreMobileNativeChatDraftAnnotations(
    to,
    readMobileNativeChatDraftInputs(from).annotations,
    'none'
  )
}

export function addMobileNativeChatDraftAnnotation(
  target: string | MobileNativeChatDraftDestination,
  input: { quote: string; comment: string; replyId?: string | null; now?: number }
): MobileNativeChatDraftAnnotation | null {
  const destination = resolveDestination(target)
  if (!destination.active) {
    return null
  }
  const created = createMobileNativeChatAnnotation(input)
  if (!created) {
    return null
  }
  updateMobileNativeChatDraftInputs(
    destination,
    (current) => ({
      ...current,
      annotations: [...current.annotations, created]
    }),
    'annotations'
  )
  return created
}

export function updateMobileNativeChatDraftAnnotationItem(
  target: string | MobileNativeChatDraftDestination,
  id: string,
  comment: string,
  now?: number
): void {
  const destination = resolveDestination(target)
  if (!destination.active) {
    return
  }
  updateMobileNativeChatDraftInputs(
    destination,
    (current) => {
      const next = updateMobileNativeChatAnnotation(current.annotations, id, comment, now)
      return next === current.annotations ? current : { ...current, annotations: next }
    },
    'annotations'
  )
}

export function removeMobileNativeChatDraftAnnotationItem(
  target: string | MobileNativeChatDraftDestination,
  id: string
): void {
  const destination = resolveDestination(target)
  if (!destination.active) {
    return
  }
  const protectedIds = readUnsettledInFlightAnnotationIds(destination.scope)
  recordDeletedAnnotationIds(destination.scope, [id], protectedIds)
  pruneInFlightSendAnnotations(destination.scope, new Set([id]))
  updateMobileNativeChatDraftInputs(
    destination,
    (current) => {
      const next = removeMobileNativeChatAnnotation(current.annotations, id)
      return next === current.annotations ? current : { ...current, annotations: next }
    },
    'annotations'
  )
}

export function clearMobileNativeChatDraftAnnotations(
  target: string | MobileNativeChatDraftDestination
): void {
  const destination = resolveDestination(target)
  if (!destination.active) {
    return
  }
  clearedAnnotationScopes.add(destination.scope)
  const protectedIds = readUnsettledInFlightAnnotationIds(destination.scope)
  const currentIds = readMobileNativeChatDraftInputs(destination.scope).annotations.map(
    (note) => note.id
  )
  recordDeletedAnnotationIds(destination.scope, [...currentIds, ...protectedIds], protectedIds)
  pruneInFlightSendAnnotations(destination.scope)
  updateMobileNativeChatDraftInputs(
    destination,
    (current) => (current.annotations.length === 0 ? current : { ...current, annotations: [] }),
    'annotations'
  )
}

/** Drops only the submitted annotation revisions so concurrent edits or new notes survive. */
export function consumeMobileNativeChatDraftAnnotations(
  target: string | MobileNativeChatDraftDestination,
  submitted: readonly Pick<MobileNativeChatDraftAnnotation, 'id' | 'updatedAt'>[]
): void {
  if (submitted.length === 0) {
    return
  }
  updateMobileNativeChatDraftInputs(
    target,
    (current) => {
      const next = consumeSubmittedMobileAnnotations(current.annotations, submitted)
      return next.length === current.annotations.length
        ? current
        : { ...current, annotations: next }
    },
    'annotations'
  )
}

export function restoreMobileNativeChatDraftAnnotations(
  target: string | MobileNativeChatDraftDestination,
  submitted: readonly MobileNativeChatDraftAnnotation[],
  persist: 'annotations' | 'none' = 'annotations'
): void {
  if (submitted.length === 0) {
    return
  }
  const destination = resolveDestination(target)
  if (!destination.active) {
    return
  }
  const deletedIds = readDeletedAnnotationIds(destination.scope)
  updateMobileNativeChatDraftInputs(
    destination,
    (current) => ({
      ...current,
      annotations: restoreMobileAnnotations(current.annotations, submitted, deletedIds)
    }),
    persist
  )
}

export function clearedBeforeRestore(scope: string): boolean {
  return clearedAnnotationScopes.has(scope)
}

// Only Clear all discards notes whose ids were still unknown when the user acted.
export function restoreSavedMobileNativeChatDraftAnnotations(
  scope: string,
  saved: readonly MobileNativeChatDraftAnnotation[],
  persist: 'annotations' | 'none' = 'none'
): void {
  if (!clearedAnnotationScopes.has(scope)) {
    restoreMobileNativeChatDraftAnnotations(scope, saved, persist)
  }
}

export function composerDraftTextForSend(
  text: string,
  intent?: MobileNativeChatSendIntent
): string {
  return intent?.annotations ? intent.annotations.composerText : text
}

export function restoreMobileNativeChatIntentAnnotations(
  target: string | MobileNativeChatDraftDestination,
  intent?: MobileNativeChatSendIntent
): void {
  if (intent?.annotations?.items.length) {
    restoreMobileNativeChatDraftAnnotations(target, intent.annotations.items)
  }
}

export function unsentMobileNativeChatDraftAnnotations(
  annotations: readonly MobileNativeChatDraftAnnotation[],
  inFlight: readonly { readonly annotations?: readonly MobileNativeChatDraftAnnotation[] }[]
): readonly MobileNativeChatDraftAnnotation[] {
  const sending = inFlight.flatMap((send) => send.annotations ?? [])
  return sending.length > 0 ? consumeSubmittedMobileAnnotations(annotations, sending) : annotations
}

export function bindSendDraftRestore<
  TOrigin extends { readonly draftDestination: MobileNativeChatDraftDestination }
>(
  restore: (
    origin: TOrigin,
    text: string,
    options?: { preserveConversationCommands?: boolean }
  ) => void,
  intent?: MobileNativeChatSendIntent
): (origin: TOrigin, text: string, options?: { preserveConversationCommands?: boolean }) => void {
  return (origin, text, options) => {
    restore(origin, composerDraftTextForSend(text, intent), options)
    restoreMobileNativeChatIntentAnnotations(origin.draftDestination, intent)
  }
}

export function returnedInFlightComposerText(send: {
  readonly text: string
  readonly composerText?: string
  readonly annotations?: readonly MobileNativeChatDraftAnnotation[]
}): string {
  return send.composerText !== undefined ? send.composerText : send.text
}
