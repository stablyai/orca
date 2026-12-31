// What a chat's unsent draft saves to disk, and how a saved one comes back.
import {
  mobileNativeChatDraftDestinationScopes,
  mobileNativeChatDraftInputScopes,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from './mobile-native-chat-draft-inputs'
import {
  mobileNativeChatMessageScopes,
  notifyMobileNativeChatDrafts as notifyDrafts,
  readMobileNativeChatDraft,
  readMobileNativeChatDraftSkills,
  typedMobileNativeChatDraft as userDraft,
  writeMobileNativeChatDraft,
  writeMobileNativeChatDraftSkills
} from './mobile-native-chat-draft-table'
import {
  readMobileNativeChatInFlightSendsByScope,
  registerSavedMobileNativeChatInFlightSends,
  restoredFiles,
  restoredImages,
  savedMobileNativeChatFiles
} from '../delivery/mobile-native-chat-in-flight-sends'
import {
  mobileNativeChatOfflineSendScopes,
  pauseMobileNativeChatOfflineSends,
  restoreMobileNativeChatOfflineSends,
  savedMobileNativeChatOfflineSends
} from '../delivery/mobile-native-chat-offline-sends'
import { consumeMobileNativeChatDraftAnnotations } from '../annotations/mobile-native-chat-draft-annotations'
import { composeAnnotatedMessageText } from '../annotations/mobile-native-chat-annotations'
import {
  readInFlightSendAnnotations,
  recordInFlightSendAnnotations
} from '../annotations/mobile-native-chat-in-flight-annotations'
import { moveMobileNativeChatTabDraft } from './mobile-native-chat-draft-move'
import { setMobileNativeChatDraftSource } from './mobile-native-chat-draft-persistence'
import {
  buildMobileNativeChatSavedDraft,
  type MobileNativeChatSavedDraft
} from './mobile-native-chat-saved-drafts'

// A crash after the queue write can leave the very same revisions in the old tray.
function reconcileSubmittedNotes(scope: string, draft: MobileNativeChatSavedDraft) {
  const items = readMobileNativeChatDraftInputs(scope).annotations
  if (!items.length) {
    return
  }
  const notes = new Map(items.map((note) => [note.id, note]))
  for (const send of draft.inFlight) {
    if (!send.submittedNotes?.length || readInFlightSendAnnotations(scope, send)) {
      continue
    }
    const submitted = send.submittedNotes.flatMap(({ id, updatedAt }) => {
      const note = notes.get(id)
      return note?.updatedAt === updatedAt ? [note] : []
    })
    const prose = send.legacyText ?? ''
    if (submitted.length && composeAnnotatedMessageText(prose, submitted) === send.text) {
      const { id, kind, sessionId } = send
      recordInFlightSendAnnotations(scope, { id, kind, sessionId }, prose, submitted)
    }
  }
  consumeMobileNativeChatDraftAnnotations(
    scope,
    [...draft.inFlight, ...(draft.queued ?? [])].flatMap((send) => send.submittedNotes ?? [])
  )
}

setMobileNativeChatDraftSource({
  move: moveMobileNativeChatTabDraft,
  pause: pauseMobileNativeChatOfflineSends,
  held: () => [...mobileNativeChatDraftDestinationScopes(), ...mobileNativeChatOfflineSendScopes()],
  saved: (only) => {
    const saved = new Map<string, MobileNativeChatSavedDraft>()
    const inFlightByScope = readMobileNativeChatInFlightSendsByScope()
    const scopes = [
      ...mobileNativeChatMessageScopes(),
      ...mobileNativeChatDraftInputScopes(),
      ...inFlightByScope.keys(),
      ...mobileNativeChatOfflineSendScopes()
    ]
    for (const scope of new Set(only ?? scopes)) {
      const inFlight = inFlightByScope.get(scope) ?? []
      const inputs = readMobileNativeChatDraftInputs(scope)
      const current = userDraft(readMobileNativeChatDraft(scope, null))
      const text = current?.text ?? ''
      const draft = buildMobileNativeChatSavedDraft({
        text,
        omitFromHistory: current?.omitFromHistory,
        skills: readMobileNativeChatDraftSkills(scope, null),
        skillOrigin: current?.skillOrigin,
        images: inputs.images,
        files: savedMobileNativeChatFiles(inputs.files),
        inFlight,
        queued: savedMobileNativeChatOfflineSends(scope, inFlight),
        targetSelection: inputs.targetSelection,
        unconfirmedPost: inputs.unconfirmedPost
      })
      if (draft) {
        saved.set(scope, draft)
      }
    }
    return saved
  },
  restore: (scope, saved, notesScope) => {
    reconcileSubmittedNotes(scope, saved)
    if (notesScope !== scope) {
      reconcileSubmittedNotes(notesScope, saved)
    }
    registerSavedMobileNativeChatInFlightSends(scope, saved.inFlight)
    restoreMobileNativeChatOfflineSends(scope, saved.queued ?? [])
    const current = readMobileNativeChatDraft(scope, null)
    const inputs = readMobileNativeChatDraftInputs(scope)
    if (saved.targetSelection && !inputs.targetSelection && !inputs.targetSelectionTouched) {
      updateMobileNativeChatDraftInputs(scope, (held) => ({
        ...held,
        targetSelection: saved.targetSelection
      }))
    }
    // Any write before the load finished, a clear or send included, outranks the saved draft; only untouched prefill yields.
    if (userDraft(current) || inputs.images.length > 0 || inputs.files.length > 0) {
      return
    }
    updateMobileNativeChatDraftInputs(scope, (held) => ({
      ...held,
      images: restoredImages(saved.images),
      files: restoredFiles(saved.files),
      unconfirmedPost: saved.unconfirmedPost
    }))
    writeMobileNativeChatDraftSkills(scope, null, saved.skills)
    if (saved.text !== '') {
      const restored = {
        text: saved.text,
        editGeneration: (current?.editGeneration ?? 0) + 1,
        omitFromHistory: saved.omitFromHistory,
        skillOrigin: saved.skillOrigin
      }
      writeMobileNativeChatDraft(scope, restored, null)
      notifyDrafts()
    }
  }
})
