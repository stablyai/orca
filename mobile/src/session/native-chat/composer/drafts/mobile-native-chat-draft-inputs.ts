import { queuedEditTextForKeptImages } from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit'
import { useCallback, useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import { pickedSkillsInText } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { PendingNativeChatImage } from '../attachments/mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from '../attachments/mobile-native-chat-file-attachment'
import { saveMobileNativeChatDraft } from './mobile-native-chat-draft-persistence'
import type { MobileNativeChatSavedTargetSelection } from './mobile-native-chat-saved-drafts'
import type { MobileNativeChatUnconfirmedPost } from './mobile-native-chat-saved-payloads'
import { MobileNativeChatDraftDestination } from './mobile-native-chat-draft-destination'
export { MobileNativeChatDraftDestination }

export type MobileNativeChatDraftInputs = {
  images: readonly PendingNativeChatImage[]
  files: readonly PendingNativeChatFile[]
  skills: readonly AgentJournalSkillRef[]
  pending?: number
  targetSelection?: MobileNativeChatSavedTargetSelection
  targetSelectionTouched?: true
  unconfirmedPost?: MobileNativeChatUnconfirmedPost
}

const empty: MobileNativeChatDraftInputs = { images: [], files: [], skills: [] }
const drafts = new Map<string, MobileNativeChatDraftInputs>()
const listeners = new Map<string, Set<() => void>>()
const destinations = new Map<string, MobileNativeChatDraftDestination>()
export function mobileNativeChatDraftDestination(scope: string): MobileNativeChatDraftDestination {
  let destination = destinations.get(scope)
  if (!destination) {
    destination = new MobileNativeChatDraftDestination(scope)
    destinations.set(scope, destination)
  }
  return destination
}
/** Whether anything was written or sent from this scope since the page opened. */
export function hasMobileNativeChatDraftDestination(scope: string): boolean {
  return destinations.has(scope)
}
export function mobileNativeChatDraftDestinationScopes(): string[] {
  return [...destinations.keys()]
}
export function readMobileNativeChatDraftInputs(scope: string | null): MobileNativeChatDraftInputs {
  return scope ? (drafts.get(scope) ?? empty) : empty
}
/** Scopes holding chips or picks, including ones with no text yet. */
export function mobileNativeChatDraftInputScopes(): string[] {
  return [...drafts.keys()]
}
export function updateMobileNativeChatDraftInputs(
  target: string | MobileNativeChatDraftDestination,
  update: (current: MobileNativeChatDraftInputs) => MobileNativeChatDraftInputs
): void {
  const destination = typeof target === 'string' ? mobileNativeChatDraftDestination(target) : target
  if (!destination.active) {
    return
  }
  drafts.set(destination.scope, update(readMobileNativeChatDraftInputs(destination.scope)))
  listeners.get(destination.scope)?.forEach((listener) => listener())
  // Chips and picks are saved with the text; a sent chip must not come back, so save at once.
  saveMobileNativeChatDraft(destination.scope, 'immediate')
}
/** Adds uploaded images to the draft they were picked for, each under a fresh chip id. */
export function addMobileNativeChatDraftImages(
  scope: MobileNativeChatDraftDestination,
  uploadedImages: Omit<PendingNativeChatImage, 'id'>[]
): void {
  updateMobileNativeChatDraftInputs(scope, (current) => ({
    ...current,
    images: [
      ...current.images,
      ...uploadedImages.map((image) => ({ ...image, id: createUuidV4() }))
    ]
  }))
}
/** Drops only these chips, keeping any attached meanwhile. */
export function removeMobileNativeChatDraftImages(
  target: string | MobileNativeChatDraftDestination,
  ids: readonly string[]
): void {
  const removed = new Set(ids)
  updateMobileNativeChatDraftInputs(target, (current) => ({
    ...current,
    images: current.images.filter((image) => !removed.has(image.id))
  }))
}
function withReturned<T extends { id: string }>(held: readonly T[], returned: readonly T[]): T[] {
  return [...held, ...returned.filter(({ id }) => !held.some((chip) => chip.id === id))]
}
/** Puts back the chips a send carried, after any attached since; returns `text` renumbered to match. */
export function returnMobileNativeChatDraftAttachments(
  destination: MobileNativeChatDraftDestination,
  images: readonly PendingNativeChatImage[],
  files: readonly PendingNativeChatFile[],
  text = ''
): string {
  if (images.length + files.length === 0) {
    return text
  }
  const held = readMobileNativeChatDraftInputs(destination.scope)
  const allImages = withReturned(held.images, images)
  updateMobileNativeChatDraftInputs(destination, (current) => ({
    ...current,
    images: allImages,
    files: withReturned(current.files, files)
  }))
  return queuedEditTextForKeptImages(
    text,
    images.map((image) => image.id),
    allImages.map((image) => image.id)
  )
}
export function subscribeMobileNativeChatDraftInputs(
  scope: string | null,
  listener: () => void
): () => void {
  if (!scope) {
    return () => {}
  }
  const scoped = listeners.get(scope) ?? new Set<() => void>()
  listeners.set(scope, scoped)
  scoped.add(listener)
  return () => {
    scoped.delete(listener)
    if (scoped.size === 0) {
      listeners.delete(scope)
    }
  }
}
export function useMobileNativeChatDraftInputs(scope: string | null): MobileNativeChatDraftInputs
export function useMobileNativeChatDraftInputs<K extends keyof MobileNativeChatDraftInputs>(
  scope: string | null,
  key: K
): MobileNativeChatDraftInputs[K]
export function useMobileNativeChatDraftInputs(
  scope: string | null,
  key?: keyof MobileNativeChatDraftInputs
) {
  const subscribe = useCallback(
    (listener: () => void) => subscribeMobileNativeChatDraftInputs(scope, listener),
    [scope]
  )
  return useSyncExternalStore(subscribe, () => {
    const inputs = readMobileNativeChatDraftInputs(scope)
    return key === undefined ? inputs : inputs[key]
  })
}
export function closeMobileNativeChatEditInputs(
  scope: string,
  to?: string | MobileNativeChatDraftDestination,
  kept: readonly PendingNativeChatImage[] = [],
  clean = false
): void {
  const destination = mobileNativeChatDraftDestination(scope)
  const input = readMobileNativeChatDraftInputs(scope)
  const target = typeof to === 'string' ? mobileNativeChatDraftDestination(to) : to
  if (target?.active) {
    updateMobileNativeChatDraftInputs(target, (current) => ({
      ...input,
      ...current,
      images: [
        ...current.images,
        ...input.images.filter(
          (image) =>
            !kept.some(
              (owned) =>
                owned.id === image.id &&
                owned.path === image.path &&
                owned.previewUri === image.previewUri
            )
        )
      ],
      files: [...current.files, ...(clean ? [] : input.files)],
      skills: [...current.skills, ...(clean ? [] : input.skills)],
      pending: (current.pending ?? 0) + (input.pending ?? 0)
    }))
    destination.redirect(target)
  } else {
    destination.close()
  }
  drafts.delete(scope)
  destinations.delete(scope)
  listeners.get(scope)?.forEach((listener) => listener())
}

export function pruneMobileNativeChatTabInputs(
  hostId: string,
  worktreeId: string,
  tabIds: readonly string[]
): string[] {
  const prefix = `${hostId}\0${worktreeId}\0`
  const retained = new Set(tabIds.map((id) => `${prefix}${id}`))
  const retired: string[] = []
  for (const scope of destinations.keys()) {
    if (scope.startsWith(prefix) && !retained.has(scope)) {
      closeMobileNativeChatEditInputs(scope)
      retired.push(scope)
    }
  }
  return retired
}

export type {
  MobileNativeChatDictationPreview,
  MobileNativeChatTextDestination
} from './mobile-composer-focus'
export {
  registerMobileNativeChatTextDestination,
  focusMobileNativeChatTextDestination,
  captureMobileNativeChatTextDestination
} from './mobile-composer-focus'
export {
  setMobileComposerFocused,
  useMobileComposerFocused,
  useMobileComposerFocus
} from './mobile-composer-focus'

export function pruneMobileNativeChatDraftSkills(
  scope: string,
  text: string,
  sigil: '$' | '/' | readonly ('$' | '/')[] = '$'
): void {
  const current = readMobileNativeChatDraftInputs(scope)
  const skills = pickedSkillsInText(
    text,
    current.skills,
    typeof sigil === 'string' ? [sigil] : sigil
  )
  if (skills.length !== current.skills.length) {
    updateMobileNativeChatDraftInputs(scope, (current) => ({ ...current, skills }))
  }
}
