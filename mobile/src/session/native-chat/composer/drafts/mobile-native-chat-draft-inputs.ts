import { queuedEditTextForKeptImages } from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../../src/shared/identifiers/non-secure-context-uuid'
import { pickedSkillsInText } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { PendingNativeChatImage } from '../attachments/mobile-native-chat-image-attachment'
import type { PendingNativeChatFile } from '../attachments/mobile-native-chat-file-attachment'
import type { MobileNativeChatDraftAnnotation } from '../annotations/mobile-native-chat-annotations'
import { saveMobileNativeChatAnnotations } from '../annotations/mobile-native-chat-annotations-persistence'
import { saveMobileNativeChatDraft } from './mobile-native-chat-draft-persistence'
import type {
  MobileNativeChatSavedTargetSelection,
  MobileNativeChatUnconfirmedPost
} from './mobile-native-chat-saved-drafts'
import { MobileNativeChatDraftDestination } from './mobile-native-chat-draft-destination'
import type { MobileDictationDraftWriter } from '../../../../dictation/mobile-dictation-away-insert'
import type {
  MobileDictationAnchor,
  MobileDictationPreview
} from '../../../../dictation/mobile-dictation-text-insertion'
import { createListenerSet } from '../../../../../../src/shared/collections/listener-set'

export { MobileNativeChatDraftDestination }

export type MobileNativeChatDraftInputs = {
  images: readonly PendingNativeChatImage[]
  files: readonly PendingNativeChatFile[]
  skills: readonly AgentJournalSkillRef[]
  annotations: readonly MobileNativeChatDraftAnnotation[]
  pending?: number
  targetSelection?: MobileNativeChatSavedTargetSelection
  targetSelectionTouched?: true
  unconfirmedPost?: MobileNativeChatUnconfirmedPost
}
const empty: MobileNativeChatDraftInputs = { images: [], files: [], skills: [], annotations: [] }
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
export const mobileNativeChatDraftInputScopes = (): string[] => [...drafts.keys()]
export function updateMobileNativeChatDraftInputs(
  target: string | MobileNativeChatDraftDestination,
  update: (current: MobileNativeChatDraftInputs) => MobileNativeChatDraftInputs,
  persist: 'draft' | 'annotations' | 'both' | 'none' = 'draft'
): void {
  const destination = typeof target === 'string' ? mobileNativeChatDraftDestination(target) : target
  if (!destination.active) {
    return
  }
  drafts.set(destination.scope, update(readMobileNativeChatDraftInputs(destination.scope)))
  listeners.get(destination.scope)?.forEach((listener) => listener())
  // Chips and picks save to the main draft row; annotations save to their own isolated slot.
  if (persist === 'draft' || persist === 'both') {
    saveMobileNativeChatDraft(destination.scope, 'immediate')
  }
  if (persist === 'annotations' || persist === 'both') {
    saveMobileNativeChatAnnotations(destination.scope, 'immediate')
  }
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
      annotations: current.annotations,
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

// Read when dictation starts: where its text will land and how to put it there.
export type MobileNativeChatTextDestination = {
  scope: string | null
  /** The question its draft answers, if any. */
  question?: string | null
  anchor: MobileDictationAnchor | null
  writer?: MobileDictationDraftWriter
  insert: (text: string) => boolean | void
}
// The words heard so far, drawn in grey where the destination will put them.
export type MobileNativeChatDictationPreview = MobileDictationPreview & {
  scope: string | null
  question?: string | null
}
const textDestinations = new Map<string, () => MobileNativeChatTextDestination>()
let focusedScope: string | null = null
export function registerMobileNativeChatTextDestination(
  scope: string,
  capture: () => MobileNativeChatTextDestination
): () => void {
  textDestinations.set(scope, capture)
  return () => {
    if (textDestinations.get(scope) === capture) {
      textDestinations.delete(scope)
    }
  }
}
export function focusMobileNativeChatTextDestination(scope: string): void {
  focusedScope = scope
}
// A closed field gives up the dictation target, so the next one falls back to the chat on screen.
export function blurMobileNativeChatTextDestination(scope: string): void {
  if (focusedScope === scope) {
    focusedScope = null
  }
}
export function captureMobileNativeChatTextDestination():
  | MobileNativeChatTextDestination
  | undefined {
  return focusedScope ? textDestinations.get(focusedScope)?.() : undefined
}

const focusedComposerScopes = new Set<string>()
const composerFocusListeners = createListenerSet()

export function setMobileComposerFocused(scope: string | null | undefined, focused: boolean): void {
  if (!scope || focusedComposerScopes.has(scope) === focused) {
    return
  }
  if (focused) {
    focusedComposerScopes.add(scope)
  } else {
    focusedComposerScopes.delete(scope)
  }
  composerFocusListeners.notify()
}

export function useMobileComposerFocused(scope: string | null | undefined): boolean {
  const read = (): boolean => (scope ? focusedComposerScopes.has(scope) : false)
  return useSyncExternalStore(composerFocusListeners.subscribe, read, read)
}

/** Tracks live composer focus (separate from dictation's sticky destination) and clears on hide/unmount. */
export function useMobileComposerFocus(scope: string | null | undefined): {
  focused: boolean
  fieldFocusProps: { onFocus: () => void; onBlur: () => void }
} {
  const storeFocused = useMobileComposerFocused(scope)
  const [localFocused, setLocalFocused] = useState(false)
  const focusedRef = useRef(false)
  const lastScopeRef = useRef(scope)
  useEffect(() => {
    if (lastScopeRef.current !== scope) {
      lastScopeRef.current = scope
      if (scope && focusedRef.current) {
        setMobileComposerFocused(scope, true)
      }
    } else if (scope && !storeFocused) {
      // External focus clear (e.g. hiding the composer) must also reset focusedRef.
      focusedRef.current = false
    }
  }, [scope, storeFocused])
  useEffect(
    () => () => {
      if (scope) {
        blurMobileNativeChatTextDestination(scope)
        setMobileComposerFocused(scope, false)
      }
    },
    [scope]
  )
  return {
    focused: scope ? storeFocused : localFocused,
    fieldFocusProps: {
      onFocus: () => {
        focusedRef.current = true
        setLocalFocused(true)
        if (scope) {
          focusMobileNativeChatTextDestination(scope)
          setMobileComposerFocused(scope, true)
        }
      },
      onBlur: () => {
        focusedRef.current = false
        setLocalFocused(false)
        setMobileComposerFocused(scope, false)
      }
    }
  }
}

export function pruneMobileNativeChatDraftSkills(
  scope: string,
  text: string,
  sigil: '$' | '/' | readonly ('$' | '/')[] = '$'
): void {
  const current = readMobileNativeChatDraftInputs(scope)
  const sigils = typeof sigil === 'string' ? ([sigil] as const) : sigil
  const skills = pickedSkillsInText(text, current.skills, sigils)
  if (skills.length !== current.skills.length) {
    updateMobileNativeChatDraftInputs(scope, (current) => ({ ...current, skills }))
  }
}
