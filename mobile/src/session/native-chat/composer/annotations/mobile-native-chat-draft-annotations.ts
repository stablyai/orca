import {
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

export function addMobileNativeChatDraftAnnotation(
  target: string | MobileNativeChatDraftDestination,
  input: { quote: string; comment: string; replyId?: string | null; now?: number }
): MobileNativeChatDraftAnnotation | null {
  const created = createMobileNativeChatAnnotation(input)
  if (!created) {
    return null
  }
  updateMobileNativeChatDraftInputs(target, (current) => ({
    ...current,
    annotations: [...current.annotations, created]
  }))
  return created
}

export function updateMobileNativeChatDraftAnnotationItem(
  target: string | MobileNativeChatDraftDestination,
  id: string,
  comment: string,
  now?: number
): void {
  updateMobileNativeChatDraftInputs(target, (current) => {
    const next = updateMobileNativeChatAnnotation(current.annotations, id, comment, now)
    return next === current.annotations ? current : { ...current, annotations: next }
  })
}

export function removeMobileNativeChatDraftAnnotationItem(
  target: string | MobileNativeChatDraftDestination,
  id: string
): void {
  updateMobileNativeChatDraftInputs(target, (current) => {
    const next = removeMobileNativeChatAnnotation(current.annotations, id)
    return next === current.annotations ? current : { ...current, annotations: next }
  })
}

export function clearMobileNativeChatDraftAnnotations(
  target: string | MobileNativeChatDraftDestination
): void {
  updateMobileNativeChatDraftInputs(target, (current) =>
    current.annotations.length === 0 ? current : { ...current, annotations: [] }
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
  updateMobileNativeChatDraftInputs(target, (current) => {
    const next = consumeSubmittedMobileAnnotations(current.annotations, submitted)
    return next.length === current.annotations.length ? current : { ...current, annotations: next }
  })
}

/** Restores submitted annotations on rejection or unconfirmed return without duplicating by id. */
export function restoreMobileNativeChatDraftAnnotations(
  target: string | MobileNativeChatDraftDestination,
  submitted: readonly MobileNativeChatDraftAnnotation[]
): void {
  if (submitted.length === 0) {
    return
  }
  updateMobileNativeChatDraftInputs(target, (current) => ({
    ...current,
    annotations: restoreMobileAnnotations(current.annotations, submitted)
  }))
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
  return send.annotations?.length ? (send.composerText ?? '') : send.text
}
