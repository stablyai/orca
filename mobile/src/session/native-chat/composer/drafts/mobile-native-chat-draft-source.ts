// What a chat's unsent draft saves to disk, and how a saved one comes back.
import { canonicalJson } from '#shared/json/canonical-json'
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
  holdsMobileNativeChatInFlightSend,
  readMobileNativeChatInFlightSendsByScope,
  registerSavedMobileNativeChatInFlightSends,
  restoredFiles,
  restoredImages,
  retireMobileNativeChatInFlightSends,
  savedMobileNativeChatFiles
} from '../delivery/mobile-native-chat-in-flight-sends'
import {
  dropMobileNativeChatOfflineSends,
  mobileNativeChatOfflineSendScopes,
  pauseMobileNativeChatOfflineSends,
  readMobileNativeChatOfflineSends,
  restoreMobileNativeChatOfflineSends,
  savedMobileNativeChatOfflineSends
} from '../delivery/mobile-native-chat-offline-sends'
import { moveMobileNativeChatTabDraft } from './mobile-native-chat-draft-move'
import { setMobileNativeChatDraftSource } from './mobile-native-chat-draft-persistence'
import type { MobileNativeChatDraftSource } from './mobile-native-chat-draft-port'
import {
  isSavedDraftKept,
  type MobileNativeChatSavedDraft
} from './mobile-native-chat-saved-drafts'

const boxOf = (draft?: MobileNativeChatSavedDraft): string =>
  canonicalJson([
    draft?.text ?? '',
    draft?.skillOrigin,
    draft?.skills ?? [],
    draft?.images ?? [],
    draft?.files ?? [],
    draft?.targetSelection,
    draft?.unconfirmedPost
  ])

const sendsOf = (draft?: MobileNativeChatSavedDraft): string =>
  canonicalJson([draft?.inFlight ?? [], draft?.queued ?? []])

function showSavedBox(scope: string, saved?: MobileNativeChatSavedDraft): void {
  updateMobileNativeChatDraftInputs(scope, (held) => ({
    ...held,
    // A photo already on screen keeps its preview, which the row doesn't hold.
    images: restoredImages(saved?.images ?? []).map(
      (image) => held.images.find(({ path }) => path === image.path) ?? image
    ),
    files: restoredFiles(saved?.files ?? []),
    targetSelection: saved?.targetSelection,
    unconfirmedPost: saved?.unconfirmedPost
  }))
  writeMobileNativeChatDraftSkills(scope, null, saved?.skills ?? [])
  const editGeneration = (readMobileNativeChatDraft(scope, null)?.editGeneration ?? 0) + 1
  writeMobileNativeChatDraft(
    scope,
    { text: saved?.text ?? '', editGeneration, skillOrigin: saved?.skillOrigin },
    null
  )
  notifyDrafts()
}

const source: MobileNativeChatDraftSource = {
  adopt: (scope, saved, before) => {
    const live = source.saved([scope]).get(scope)
    const inputs = readMobileNativeChatDraftInputs(scope)
    const uploading = Boolean(inputs.pending) || inputs.images.some(({ path }) => !path)
    if (!uploading && boxOf(live) === boxOf(before) && boxOf(saved) !== boxOf(before)) {
      showSavedBox(scope, saved)
    }
    const busy =
      holdsMobileNativeChatInFlightSend(scope) ||
      readMobileNativeChatOfflineSends(scope).some((send) => send.sending || send.editKey)
    if (!busy && sendsOf(live) === sendsOf(before) && sendsOf(saved) !== sendsOf(before)) {
      retireMobileNativeChatInFlightSends(scope)
      registerSavedMobileNativeChatInFlightSends(scope, saved?.inFlight ?? [])
      dropMobileNativeChatOfflineSends(scope)
      restoreMobileNativeChatOfflineSends(scope, saved?.queued ?? [])
    }
  },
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
      // Chips riding a send are saved with it, not twice.
      const sending = new Set(
        inFlight.flatMap((send) => [...send.images, ...send.files]).map((chip) => chip.path)
      )
      const inputs = readMobileNativeChatDraftInputs(scope)
      const current = userDraft(readMobileNativeChatDraft(scope, null))
      const text = current?.text ?? ''
      const draft: MobileNativeChatSavedDraft = {
        text,
        skills: text === '' ? [] : [...readMobileNativeChatDraftSkills(scope, null)],
        skillOrigin: text === '' ? undefined : current?.skillOrigin,
        // A photo still uploading (no path yet) is saved once it lands.
        images: inputs.images.flatMap(({ path }) => (!path || sending.has(path) ? [] : [{ path }])),
        files: savedMobileNativeChatFiles(inputs.files).filter((file) => !sending.has(file.path)),
        inFlight,
        queued: savedMobileNativeChatOfflineSends(scope, inFlight),
        ...(inputs.targetSelection ? { targetSelection: inputs.targetSelection } : {}),
        ...(inputs.unconfirmedPost ? { unconfirmedPost: inputs.unconfirmedPost } : {})
      }
      if (isSavedDraftKept(draft)) {
        saved.set(scope, draft)
      }
    }
    return saved
  },
  restore: (scope, saved) => {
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
        skillOrigin: saved.skillOrigin
      }
      writeMobileNativeChatDraft(scope, restored, null)
      notifyDrafts()
    }
  }
}

setMobileNativeChatDraftSource(source)
