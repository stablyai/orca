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
  adoptMobileNativeChatInFlightSends,
  readMobileNativeChatInFlightSendsByScope,
  registerSavedMobileNativeChatInFlightSends,
  restoredFiles,
  restoredImages,
  savedMobileNativeChatFiles
} from '../delivery/mobile-native-chat-in-flight-sends'
import {
  adoptMobileNativeChatOfflineSends,
  mobileNativeChatOfflineSendScopes,
  pauseMobileNativeChatOfflineSends,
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

type Chip = { readonly path: string | null }

/** The chips held here, without those another page took off and with those it added. */
function withOtherPagesChips<T extends Chip>(
  held: readonly T[],
  saved: readonly T[],
  before: readonly Chip[]
): T[] {
  const has = (chips: readonly Chip[], { path }: Chip) => chips.some((chip) => chip.path === path)
  return [
    ...held.filter((chip) => !has(before, chip) || has(saved, chip)),
    ...saved.filter((chip) => !has(before, chip) && !has(held, chip))
  ]
}

const wordsOf = (draft?: MobileNativeChatSavedDraft): string =>
  canonicalJson([draft?.text ?? '', draft?.skillOrigin, draft?.skills ?? []])

const source: MobileNativeChatDraftSource = {
  adopt: (scope, saved, before) => {
    const live = source.saved([scope]).get(scope)
    const unchanged = (partOf: (draft?: MobileNativeChatSavedDraft) => string): boolean =>
      partOf(live) === partOf(before) && partOf(saved) !== partOf(before)
    const target = unchanged((draft) => canonicalJson(draft?.targetSelection))
    const post = unchanged((draft) => canonicalJson(draft?.unconfirmedPost))
    updateMobileNativeChatDraftInputs(scope, (held) => ({
      ...held,
      images: withOtherPagesChips(
        held.images,
        restoredImages(saved?.images ?? []),
        before?.images ?? []
      ),
      files: withOtherPagesChips(
        held.files,
        restoredFiles(saved?.files ?? []),
        before?.files ?? []
      ),
      targetSelection: target ? saved?.targetSelection : held.targetSelection,
      unconfirmedPost: post ? saved?.unconfirmedPost : held.unconfirmedPost
    }))
    if (unchanged(wordsOf)) {
      writeMobileNativeChatDraftSkills(scope, null, saved?.skills ?? [])
      const editGeneration = (readMobileNativeChatDraft(scope, null)?.editGeneration ?? 0) + 1
      writeMobileNativeChatDraft(
        scope,
        { text: saved?.text ?? '', editGeneration, skillOrigin: saved?.skillOrigin },
        null
      )
      notifyDrafts()
    }
    adoptMobileNativeChatInFlightSends(scope, saved?.inFlight ?? [], before?.inFlight ?? [])
    if (canonicalJson(saved?.queued ?? []) !== canonicalJson(before?.queued ?? [])) {
      adoptMobileNativeChatOfflineSends(scope, saved?.queued ?? [], before?.queued ?? [])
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
