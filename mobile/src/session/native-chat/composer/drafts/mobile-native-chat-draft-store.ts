import { useSyncExternalStore, type SetStateAction } from 'react'
import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { appendReturnedDraftText } from '../../../../../../src/shared/native-chat/input/drafts/returned-draft-text'
import { isNativeChatPickedSkillDraft } from '../../../../../../src/shared/native-chat/input/commands/native-chat-side-chat-command'
import {
  returnMobileNativeChatDraftAttachments,
  closeMobileNativeChatEditInputs,
  mobileNativeChatDraftDestination,
  mobileNativeChatDraftInputScopes,
  pruneMobileNativeChatTabInputs,
  pruneMobileNativeChatDraftSkills,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  type MobileNativeChatDraftDestination
} from './mobile-native-chat-draft-inputs'
import {
  dropMobileNativeChatDraftWords,
  mobileNativeChatBoxDrafts as drafts,
  notifyMobileNativeChatDrafts as notifyDrafts,
  readMobileNativeChatOwnDraft,
  readMobileNativeChatOwnSkills,
  subscribeMobileNativeChatDrafts as subscribe,
  writeMobileNativeChatOwnDraft,
  writeMobileNativeChatOwnSkills,
  type MobileNativeChatDraft as Draft
} from './mobile-native-chat-draft-table'
import type { MobileNativeChatLaunchDraftSeed } from './use-mobile-native-chat-launch-draft-seed'
import {
  readMobileNativeChatInFlightSend,
  readMobileNativeChatInFlightSendsByScope,
  registerSavedMobileNativeChatInFlightSends,
  retireMobileNativeChatInFlightSends,
  restoredImages,
  restoredFiles,
  savedMobileNativeChatFiles,
  settleMobileNativeChatInFlightSend
} from '../delivery/mobile-native-chat-in-flight-sends'
import {
  dropMobileNativeChatOfflineSends,
  mobileNativeChatOfflineSendScopes,
  restoreMobileNativeChatOfflineSends,
  returnMobileNativeChatInFlightToOfflineQueue,
  savedMobileNativeChatOfflineSends
} from '../delivery/mobile-native-chat-offline-sends'
import {
  closeSavedMobileNativeChatDraft,
  retainSavedMobileNativeChatDrafts,
  saveMobileNativeChatDraft,
  setMobileNativeChatDraftSource
} from './mobile-native-chat-draft-persistence'
import {
  isSavedDraftKept,
  type MobileNativeChatSavedDraft
} from './mobile-native-chat-saved-drafts'

// Text and its edit revision outlive the screen while its tab remains open.

// Seeded launch-context text per scope; null marks a permanent decline so a
// cleared composer never resurrects the prefill, even after leaving the screen.
export const mobileNativeChatLaunchDraftSeeds = new Map<
  string,
  MobileNativeChatLaunchDraftSeed | null
>()

export function recordMobileNativeChatSkillPick(
  draftKey: string,
  skill: { token: string; path?: string },
  atCommandPosition = true
): void {
  const current = drafts.get(draftKey) ?? { text: '', editGeneration: 0 }
  const name = skill.token.slice(1)
  // A pick replaces whatever file its token named before, like re-picking a desktop chip.
  updateMobileNativeChatDraftInputs(draftKey, (inputs) => {
    const kept = inputs.skills.filter((held) => held.name !== name)
    return { ...inputs, skills: skill.path ? [...kept, { name, path: skill.path }] : kept }
  })
  drafts.set(draftKey, atCommandPosition ? { ...current, skillOrigin: skill.token } : current)
  saveMobileNativeChatDraft(draftKey, 'deferred')
}

// A rejected send's restored text gets back the files it named, even if newer edits dropped them.
export function restoreMobileNativeChatPickedSkills(
  target: string | MobileNativeChatDraftDestination,
  skills: readonly AgentJournalSkillRef[]
): void {
  const destination = typeof target === 'string' ? mobileNativeChatDraftDestination(target) : target
  const draftKey = destination.scope
  if (!destination.active || !readMobileNativeChatOwnDraft(draftKey) || skills.length === 0) {
    return
  }
  const own = readMobileNativeChatOwnSkills(draftKey)
  const paths = new Set(own.map((skill) => skill.path))
  writeMobileNativeChatOwnSkills(draftKey, [
    ...own,
    ...skills.filter((skill) => !paths.has(skill.path))
  ])
  saveMobileNativeChatDraft(draftKey, 'deferred')
}

/** A later pick of Orca's same-named command row decides the send, as on desktop. */
export function forgetMobileNativeChatSkillOrigin(draftKey: string, token: string): void {
  const current = drafts.get(draftKey)
  if (current?.skillOrigin !== token) {
    return
  }
  drafts.set(draftKey, { ...current, skillOrigin: undefined })
  saveMobileNativeChatDraft(draftKey, 'deferred')
}

export function readMobileNativeChatSkillOrigin(draftKey: string): string | null {
  return drafts.get(draftKey)?.skillOrigin ?? null
}

export function readMobileNativeChatPickedSkills(draftKey: string): AgentJournalSkillRef[] {
  return [...readMobileNativeChatDraftInputs(draftKey).skills]
}

export function setMobileNativeChatDraftText(
  target: string | MobileNativeChatDraftDestination,
  update: SetStateAction<string>,
  kind: 'edit' | 'sent' | 'set' | 'seed' | 'launch' = 'set'
): void {
  const destination = typeof target === 'string' ? mobileNativeChatDraftDestination(target) : target
  if (!destination.active) {
    return
  }
  const draftKey = destination.scope
  // Typing and sending are the box's; anything else, a rejected send included, is the chat's own.
  const boxed = kind === 'edit' || kind === 'sent'
  const current = boxed ? drafts.get(draftKey) : readMobileNativeChatOwnDraft(draftKey)
  const text = current?.text ?? ''
  // Transcript history can settle after the user has already typed the same text.
  if (kind === 'launch' && userDraft(current)?.text) {
    return
  }
  const next = typeof update === 'function' ? update(text) : update
  if (next === text && kind !== 'edit') {
    return
  }
  // Send clears and restores are not edits, so a rejected draft keeps its picks.
  if (kind === 'edit') {
    pruneMobileNativeChatDraftSkills(draftKey, next)
  }
  const origin = current?.skillOrigin
  // An adopted prompt can return after an undo or a rejected send.
  const parked = current?.prefill && mobileNativeChatLaunchDraftSeeds.get(draftKey)
  const prefill = next === text || parked ? current?.prefill : undefined
  const written: Draft = {
    text: next,
    prefill: kind === 'launch' ? next : prefill,
    editGeneration: (current?.editGeneration ?? 0) + 1,
    skillOrigin: kind === 'edit' && !isNativeChatPickedSkillDraft(origin, next) ? undefined : origin
  }
  if (boxed) {
    drafts.set(draftKey, written)
  } else {
    writeMobileNativeChatOwnDraft(draftKey, written)
  }
  if (next !== text) {
    const edited = kind !== 'seed' && kind !== 'launch'
    saveMobileNativeChatDraft(draftKey, next === '' ? 'immediate' : 'deferred', edited)
    notifyDrafts()
  }
}

export function editMobileNativeChatDraft(draftKey: string, update: SetStateAction<string>): void {
  setMobileNativeChatDraftText(draftKey, update, 'edit')
}

export function readMobileNativeChatDraftText(draftKey: string): string {
  return drafts.get(draftKey)?.text ?? ''
}

export function readMobileNativeChatDraftEditGeneration(draftKey: string): number {
  return drafts.get(draftKey)?.editGeneration ?? 0
}

export function clearMobileNativeChatDraftForSend(
  target: string | MobileNativeChatDraftDestination,
  editGeneration: number,
  text: string
): void {
  const destination = typeof target === 'string' ? mobileNativeChatDraftDestination(target) : target
  if (!destination.active) {
    return
  }
  const draftKey = destination.scope
  const current = drafts.get(draftKey)
  if ((current?.editGeneration ?? 0) === editGeneration && (current?.text ?? '') === text) {
    setMobileNativeChatDraftText(destination, '', 'sent')
  }
}

function retireTabText(scope: string): boolean {
  const text = userDraft(readMobileNativeChatOwnDraft(scope))?.text
  const changed = dropMobileNativeChatDraftWords(scope)
  mobileNativeChatLaunchDraftSeeds.delete(scope)
  retireMobileNativeChatInFlightSends(scope)
  dropMobileNativeChatOfflineSends(scope)
  if (text) {
    saveMobileNativeChatDraft(scope, 'immediate', true)
  }
  return changed
}

/** Puts an unconfirmed saved send back, chips included, then forgets it; true when it went to the box, not the queue. */
export function returnMobileNativeChatInFlightSend(id: string): boolean {
  const entry = readMobileNativeChatInFlightSend(id)
  if (!entry) {
    return false
  }
  const { send } = entry
  const { text, skills, images, files, command } = send
  const destination = mobileNativeChatDraftDestination(entry.scope)
  if (returnMobileNativeChatInFlightToOfflineQueue(entry.scope, destination.active, send)) {
    settleMobileNativeChatInFlightSend(id)
    return false
  }
  setMobileNativeChatDraftText(destination, (current) =>
    appendReturnedDraftText(current, text, { preserveConversationCommands: command })
  )
  restoreMobileNativeChatPickedSkills(destination, skills)
  returnMobileNativeChatDraftAttachments(destination, restoredImages(images), restoredFiles(files))
  settleMobileNativeChatInFlightSend(id)
  return true
}

export function closeMobileNativeChatTabDraft(scope: string): void {
  closeMobileNativeChatEditInputs(scope)
  closeSavedMobileNativeChatDraft(scope)
  if (retireTabText(scope)) {
    notifyDrafts()
  }
}

export function pruneMobileNativeChatTabDrafts(
  hostId: string,
  worktreeId: string,
  tabIds: readonly string[]
): void {
  let changed = false
  for (const scope of pruneMobileNativeChatTabInputs(hostId, worktreeId, tabIds)) {
    changed = retireTabText(scope) || changed
  }
  retainSavedMobileNativeChatDrafts(hostId, worktreeId, tabIds)
  if (changed) {
    notifyDrafts()
  }
}

function userDraft(draft?: Draft): Draft | undefined {
  return draft?.text === draft?.prefill ? undefined : draft
}

setMobileNativeChatDraftSource({
  saved: () => {
    const saved = new Map<string, MobileNativeChatSavedDraft>()
    const inFlightByScope = readMobileNativeChatInFlightSendsByScope()
    const scopes = [
      ...drafts.keys(),
      ...mobileNativeChatDraftInputScopes(),
      ...inFlightByScope.keys(),
      ...mobileNativeChatOfflineSendScopes()
    ]
    for (const scope of new Set(scopes)) {
      const inFlight = inFlightByScope.get(scope) ?? []
      // Chips riding a send are saved with it, not twice.
      const sending = new Set(
        inFlight.flatMap((send) => [...send.images, ...send.files]).map((chip) => chip.path)
      )
      const inputs = readMobileNativeChatDraftInputs(scope)
      const current = userDraft(readMobileNativeChatOwnDraft(scope))
      const text = current?.text ?? ''
      const draft: MobileNativeChatSavedDraft = {
        text,
        skills: text === '' ? [] : [...readMobileNativeChatOwnSkills(scope)],
        skillOrigin: text === '' ? undefined : current?.skillOrigin,
        // A photo still uploading (no path yet) is saved once it lands.
        images: inputs.images.flatMap(({ path }) => (!path || sending.has(path) ? [] : [{ path }])),
        files: savedMobileNativeChatFiles(inputs.files).filter((file) => !sending.has(file.path)),
        inFlight,
        queued: savedMobileNativeChatOfflineSends(scope, inFlight),
        ...(inputs.targetSelection ? { targetSelection: inputs.targetSelection } : {})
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
    const current = readMobileNativeChatOwnDraft(scope)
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
      files: restoredFiles(saved.files)
    }))
    writeMobileNativeChatOwnSkills(scope, saved.skills)
    if (saved.text !== '') {
      writeMobileNativeChatOwnDraft(scope, {
        text: saved.text,
        editGeneration: (current?.editGeneration ?? 0) + 1,
        skillOrigin: saved.skillOrigin
      })
      notifyDrafts()
    }
  }
})

export function useMobileNativeChatDraft(draftKey: string | null): string {
  const read = (): string => (draftKey ? (drafts.get(draftKey)?.text ?? '') : '')
  return useSyncExternalStore(subscribe, read, read)
}

export function useMobileNativeChatDraftHasText(draftKey: string | null): boolean {
  const read = (): boolean => (draftKey ? /\S/.test(drafts.get(draftKey)?.text ?? '') : false)
  return useSyncExternalStore(subscribe, read, read)
}

export type MobileComposerWriter = ((text: string) => boolean) & {
  captureOrigin?: () => (text: string) => boolean
}
