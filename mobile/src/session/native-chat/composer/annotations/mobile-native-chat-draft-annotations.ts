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
  pruneInFlightSendAnnotations,
  readUnsettledInFlightAnnotationIds
} from './mobile-native-chat-in-flight-annotations'

const touchedAnnotationScopes = new Set<string>()

function resolveDestination(
  target: string | MobileNativeChatDraftDestination
): MobileNativeChatDraftDestination {
  return typeof target === 'string' ? mobileNativeChatDraftDestination(target) : target
}

export function retireMobileNativeChatAnnotationTracking(scope: string): void {
  clearAnnotationTombstones(scope)
  touchedAnnotationScopes.delete(scope)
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
  touchedAnnotationScopes.add(destination.scope)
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
  touchedAnnotationScopes.add(destination.scope)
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
  touchedAnnotationScopes.add(destination.scope)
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
  touchedAnnotationScopes.add(destination.scope)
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

/** Restores submitted annotations on rejection or unconfirmed return without duplicating by id or resurrecting deleted notes. */
export function restoreMobileNativeChatDraftAnnotations(
  target: string | MobileNativeChatDraftDestination,
  submitted: readonly MobileNativeChatDraftAnnotation[]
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
    'annotations'
  )
}

/** Restores annotations loaded from persistent storage unless this tab already saw local annotation activity. */
export function restoreSavedMobileNativeChatDraftAnnotations(
  scope: string,
  saved: readonly MobileNativeChatDraftAnnotation[]
): void {
  if (
    saved.length === 0 ||
    touchedAnnotationScopes.has(scope) ||
    readMobileNativeChatDraftInputs(scope).annotations.length > 0
  ) {
    return
  }
  updateMobileNativeChatDraftInputs(
    scope,
    (current) =>
      current.annotations.length > 0 ? current : { ...current, annotations: [...saved] },
    'none'
  )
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
