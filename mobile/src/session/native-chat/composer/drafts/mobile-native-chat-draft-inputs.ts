import { useCallback, useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import { pickedSkillsInText } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { getNativeChatAgentProfile } from '../../../../../../src/shared/native-chat/input/commands/native-chat-agent-profiles'
import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { PendingNativeChatImage } from '../attachments/mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from '../attachments/mobile-native-chat-file-attachment'
import { saveMobileNativeChatDraft } from './mobile-native-chat-draft-persistence'
import type {
  MobileNativeChatSavedTargetSelection,
  MobileNativeChatUnconfirmedPost
} from './mobile-native-chat-saved-drafts'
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

export function mobileNativeChatQueuedDraftChange(
  change: (text: string) => void,
  scope: string | null | undefined,
  agent: string | null
): (text: string) => void {
  if (!scope) {
    return change
  }
  const prefix = getNativeChatAgentProfile(agent)?.skillPrefix ?? '/'
  return (text) => {
    pruneMobileNativeChatDraftSkills(scope, text, prefix)
    change(text)
  }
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
/** Puts back the chips an unconfirmed send carried, after any attached since. */
export function returnMobileNativeChatDraftAttachments(
  destination: MobileNativeChatDraftDestination,
  images: readonly PendingNativeChatImage[],
  files: readonly PendingNativeChatFile[]
): void {
  updateMobileNativeChatDraftInputs(destination, (current) => ({
    ...current,
    images: [...current.images, ...images],
    files: [...current.files, ...files]
  }))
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
  blurMobileNativeChatTextDestination,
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
