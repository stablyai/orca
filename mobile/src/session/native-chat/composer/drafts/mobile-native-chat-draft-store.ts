import { useSyncExternalStore, type SetStateAction } from 'react'
import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import { queuedEditTextForKeptImages } from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit'
import { appendReturnedDraftText } from '../../../../../../src/shared/native-chat/input/drafts/returned-draft-text'
import { isNativeChatPickedSkillDraft } from '../../../../../../src/shared/native-chat/input/commands/native-chat-side-chat-command'
import {
  returnMobileNativeChatDraftAttachments,
  removeMobileNativeChatDraftImages,
  closeMobileNativeChatEditInputs,
  mobileNativeChatDraftDestination,
  pruneMobileNativeChatTabInputs,
  pruneMobileNativeChatDraftSkills,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  type MobileNativeChatDraftDestination
} from './mobile-native-chat-draft-inputs'
import {
  dropMobileNativeChatDrafts,
  notifyMobileNativeChatDrafts as notifyDrafts,
  readMobileNativeChatBoxQuestion,
  readMobileNativeChatDraft,
  readMobileNativeChatDraftSkills,
  subscribeMobileNativeChatDrafts as subscribe,
  typedMobileNativeChatDraft as userDraft,
  writeMobileNativeChatDraft,
  writeMobileNativeChatDraftSkills,
  type MobileNativeChatDraftQuestion
} from './mobile-native-chat-draft-table'
import './mobile-native-chat-draft-source'
import * as draftAnnotations from '../annotations/mobile-native-chat-draft-annotations'
import { returnPausedInFlightSend } from '../annotations/mobile-native-chat-annotations-source'
import type { MobileNativeChatLaunchDraftSeed } from './use-mobile-native-chat-launch-draft-seed'
import {
  readMobileNativeChatInFlightSend,
  retireMobileNativeChatInFlightSends,
  restoredImages,
  restoredFiles,
  settleMobileNativeChatInFlightSend
} from '../delivery/mobile-native-chat-in-flight-sends'
import { dropMobileNativeChatOfflineSends } from '../delivery/mobile-native-chat-offline-sends'
import {
  closeSavedMobileNativeChatDraft,
  moveReopenedMobileNativeChatDrafts,
  retainSavedMobileNativeChatDrafts,
  saveMobileNativeChatDraft,
  giveUpSavedMobileNativeChatDraft
} from './mobile-native-chat-draft-persistence'
import {
  isMobileNativeChatDraftUnsaved,
  subscribeMobileNativeChatUnsavedDrafts
} from './mobile-native-chat-unsaved-drafts'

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
  const current = readMobileNativeChatDraft(draftKey) ?? { text: '', editGeneration: 0 }
  const name = skill.token.slice(1)
  // A pick replaces whatever file its token named before, like re-picking a desktop chip.
  updateMobileNativeChatDraftInputs(draftKey, (inputs) => {
    const kept = inputs.skills.filter((held) => held.name !== name)
    return { ...inputs, skills: skill.path ? [...kept, { name, path: skill.path }] : kept }
  })
  writeMobileNativeChatDraft(
    draftKey,
    atCommandPosition ? { ...current, skillOrigin: skill.token } : current
  )
  saveMobileNativeChatDraft(draftKey, 'deferred')
}

// A rejected send's restored text gets back the files it named, even if newer edits dropped them.
export function restoreMobileNativeChatPickedSkills(
  target: string | MobileNativeChatDraftDestination,
  skills: readonly AgentJournalSkillRef[],
  question: MobileNativeChatDraftQuestion = null
): void {
  const destination = typeof target === 'string' ? mobileNativeChatDraftDestination(target) : target
  const draftKey = destination.scope
  if (
    !destination.active ||
    !readMobileNativeChatDraft(draftKey, question) ||
    skills.length === 0
  ) {
    return
  }
  const own = readMobileNativeChatDraftSkills(draftKey, question)
  const paths = new Set(own.map((skill) => skill.path))
  writeMobileNativeChatDraftSkills(draftKey, question, [
    ...own,
    ...skills.filter((skill) => !paths.has(skill.path))
  ])
  saveMobileNativeChatDraft(draftKey, 'deferred')
}

/** A later pick of Orca's same-named command row decides the send, as on desktop. */
export function forgetMobileNativeChatSkillOrigin(draftKey: string, token: string): void {
  const current = readMobileNativeChatDraft(draftKey)
  if (current?.skillOrigin !== token) {
    return
  }
  writeMobileNativeChatDraft(draftKey, { ...current, skillOrigin: undefined })
  saveMobileNativeChatDraft(draftKey, 'deferred')
}

export function readMobileNativeChatSkillOrigin(
  draftKey: string,
  question?: MobileNativeChatDraftQuestion
): string | null {
  return readMobileNativeChatDraft(draftKey, question)?.skillOrigin ?? null
}

export function readMobileNativeChatPickedSkills(draftKey: string): AgentJournalSkillRef[] {
  return [...readMobileNativeChatDraftInputs(draftKey).skills]
}

export function privateDraft(scope: string | null): boolean {
  return !!scope && readMobileNativeChatDraft(scope)?.omitFromHistory === true
}

export function setMobileNativeChatDraftText(
  target: string | MobileNativeChatDraftDestination,
  update: SetStateAction<string>,
  kind: 'edit' | 'set' | 'seed' | 'launch' = 'set',
  // Typing is the box's; anything else, a refused send included, is the chat's own message.
  question?: MobileNativeChatDraftQuestion,
  privateText = false
): void {
  const destination = typeof target === 'string' ? mobileNativeChatDraftDestination(target) : target
  if (!destination.active) {
    return
  }
  const draftKey = destination.scope
  const inBox = readMobileNativeChatBoxQuestion(draftKey)
  const owner = question === undefined ? (kind === 'edit' ? inBox : null) : question
  const current = readMobileNativeChatDraft(draftKey, owner)
  const text = current?.text ?? ''
  // Transcript history can settle after the user has already typed the same text.
  if (kind === 'launch' && userDraft(current)?.text) {
    return
  }
  const next = typeof update === 'function' ? update(text) : update
  const omitFromHistory = !!next && (privateText || current?.omitFromHistory)
  const privacyChanged = !!omitFromHistory !== !!current?.omitFromHistory
  if (next === text && kind !== 'edit' && !privacyChanged) {
    return
  }
  // Send clears and restores are not edits, so a rejected draft keeps its picks.
  if (kind === 'edit' && owner === inBox) {
    pruneMobileNativeChatDraftSkills(draftKey, next)
  }
  const origin = current?.skillOrigin
  // An adopted prompt can return after an undo or a rejected send.
  const parked = current?.prefill && mobileNativeChatLaunchDraftSeeds.get(draftKey)
  const prefill = next === text || parked ? current?.prefill : undefined
  const written = {
    text: next,
    omitFromHistory,
    prefill: kind === 'launch' ? next : prefill,
    editGeneration: (current?.editGeneration ?? 0) + 1,
    // Words put into an empty box are new, even when they start like the skill just sent.
    skillOrigin:
      kind === 'edit' && (text === '' || !isNativeChatPickedSkillDraft(origin, next))
        ? undefined
        : origin
  }
  writeMobileNativeChatDraft(draftKey, written, owner)
  if (next !== text || privacyChanged) {
    // An answer isn't saved, and must not count as an edit to the chat's words still loading.
    if (owner === null) {
      const edited = kind === 'edit' || kind === 'set'
      saveMobileNativeChatDraft(
        draftKey,
        next === '' ? 'immediate' : 'deferred',
        edited,
        next === ''
      )
    }
    notifyDrafts()
  }
}

export type MobileNativeChatReturnedSend = {
  /** The skill picked to lead the text; null when it was typed. */
  skillOrigin: string | null | undefined
  /** The skill files it named; a terminal chat sends none. */
  skills?: readonly AgentJournalSkillRef[]
  omitFromHistory?: boolean
  preserveConversationCommands?: boolean
}

/** Gives an unsent message back to the box, after any newer words there. */
export function returnMobileNativeChatDraftText(
  destination: MobileNativeChatDraftDestination,
  text: string,
  { skillOrigin, skills, omitFromHistory, ...options }: MobileNativeChatReturnedSend,
  question: MobileNativeChatDraftQuestion = null
): void {
  if (!destination.active) {
    return
  }
  const current = readMobileNativeChatDraft(destination.scope, question) ?? {
    text: '',
    editGeneration: 0
  }
  const next = appendReturnedDraftText(current.text, text, options)
  // The box may still hold another send's picks; newer words keep their own.
  if (next === text && next !== current.text) {
    const led = { ...current, skillOrigin: skillOrigin ?? undefined }
    writeMobileNativeChatDraft(destination.scope, led, question)
    if (skills) {
      writeMobileNativeChatDraftSkills(destination.scope, question, [])
    }
  }
  setMobileNativeChatDraftText(destination, next, 'set', question, omitFromHistory)
  restoreMobileNativeChatPickedSkills(destination, skills ?? [], question)
}

/** Drops an attached image and its `[Image #N]`; the later ones count down. */
export function takeMobileNativeChatDraftImage(draftKey: string, id: string): void {
  const from = readMobileNativeChatDraftInputs(draftKey).images.map((image) => image.id)
  const to = from.filter((kept) => kept !== id)
  if (to.length === from.length) {
    return
  }
  setMobileNativeChatDraftText(draftKey, (text) => queuedEditTextForKeptImages(text, from, to))
  removeMobileNativeChatDraftImages(draftKey, [id])
}

export function editMobileNativeChatDraft(
  draftKey: string,
  update: SetStateAction<string>,
  question?: MobileNativeChatDraftQuestion
): void {
  setMobileNativeChatDraftText(draftKey, update, 'edit', question)
}

export function readMobileNativeChatDraftText(draftKey: string): string {
  return readMobileNativeChatDraft(draftKey)?.text ?? ''
}

export function readMobileNativeChatDraftEditGeneration(draftKey: string): number {
  return readMobileNativeChatDraft(draftKey)?.editGeneration ?? 0
}

export function clearMobileNativeChatDraftForSend(
  target: string | MobileNativeChatDraftDestination,
  editGeneration: number,
  text: string,
  question: MobileNativeChatDraftQuestion = null
): void {
  const destination = typeof target === 'string' ? mobileNativeChatDraftDestination(target) : target
  if (!destination.active) {
    return
  }
  const current = readMobileNativeChatDraft(destination.scope, question)
  if ((current?.editGeneration ?? 0) === editGeneration && (current?.text ?? '') === text) {
    setMobileNativeChatDraftText(destination, '', 'set', question)
  }
}

function retireTabText(scope: string): boolean {
  const typed = userDraft(readMobileNativeChatDraft(scope, null))
  const changed = dropMobileNativeChatDrafts(scope)
  mobileNativeChatLaunchDraftSeeds.delete(scope)
  draftAnnotations.retireMobileNativeChatAnnotationTracking(scope)
  retireMobileNativeChatInFlightSends(scope)
  dropMobileNativeChatOfflineSends(scope)
  if (typed) {
    giveUpSavedMobileNativeChatDraft(scope)
  }
  if (typed?.text) {
    saveMobileNativeChatDraft(scope, 'immediate', true, true)
  }
  return changed
}

// Mid-turn terminal delivery may still succeed. Keep uncertain batches for explicit retry only.
export function pauseUnconfirmedAnnotationBatch(key: string): void {
  const entry = readMobileNativeChatInFlightSend(key)
  if (entry?.send.queuedDuringWork && entry.send.omitFromHistory) {
    const destination = mobileNativeChatDraftDestination(entry.scope)
    if (returnPausedInFlightSend(entry.scope, destination, entry.send)) {
      settleMobileNativeChatInFlightSend(key, 'queued')
    }
  }
}

/** Puts an unconfirmed saved send back, chips included, then forgets it; true when it went to the box, not the queue. */
export function returnMobileNativeChatInFlightSend(id: string): boolean {
  const entry = readMobileNativeChatInFlightSend(id)
  if (!entry) {
    return false
  }
  const { send } = entry
  const { skills, images, files, command } = send
  const destination = mobileNativeChatDraftDestination(entry.scope)
  if (returnPausedInFlightSend(entry.scope, destination, send)) {
    settleMobileNativeChatInFlightSend(id, 'queued')
    return false
  }
  const returnedText = returnMobileNativeChatDraftAttachments(
    destination,
    entry.carriedImages?.length ? entry.carriedImages : restoredImages(images),
    restoredFiles(files),
    draftAnnotations.returnedInFlightComposerText(send)
  )
  returnMobileNativeChatDraftText(destination, returnedText, {
    skillOrigin: send.skillOrigin,
    skills,
    omitFromHistory: send.omitFromHistory,
    preserveConversationCommands: command
  })
  draftAnnotations.restoreMobileNativeChatDraftAnnotations(destination, send.annotations ?? [])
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
  listedTabs: readonly MobileSessionTab[],
  keptTabIds: readonly string[]
): void {
  const retained = [
    ...listedTabs.map((tab) => tab.id),
    ...keptTabIds,
    ...moveReopenedMobileNativeChatDrafts(hostId, worktreeId, listedTabs, keptTabIds)
  ]
  let changed = false
  for (const scope of pruneMobileNativeChatTabInputs(hostId, worktreeId, retained)) {
    changed = retireTabText(scope) || changed
  }
  retainSavedMobileNativeChatDrafts(hostId, worktreeId, retained)
  if (changed) {
    notifyDrafts()
  }
}

export function useMobileNativeChatDraft(draftKey: string | null): string {
  const read = (): string => (draftKey ? readMobileNativeChatDraftText(draftKey) : '')
  return useSyncExternalStore(subscribe, read, read)
}

export function useMobileNativeChatBoxQuestion(
  draftKey: string | null | undefined
): MobileNativeChatDraftQuestion {
  const read = (): MobileNativeChatDraftQuestion =>
    draftKey ? readMobileNativeChatBoxQuestion(draftKey) : null
  return useSyncExternalStore(subscribe, read, read)
}

export function useMobileNativeChatDraftHasText(draftKey: string | null): boolean {
  const read = (): boolean =>
    draftKey ? /\S/.test(readMobileNativeChatDraftText(draftKey)) : false
  return useSyncExternalStore(subscribe, read, read)
}

export function useMobileNativeChatComposerDraftUnsaved(
  draftKey: string | null | undefined,
  enabled: boolean
): boolean {
  const scope = enabled ? draftKey : null
  const answeringQuestion = useMobileNativeChatBoxQuestion(scope) !== null
  const activeScope = answeringQuestion ? null : scope
  const read = (): boolean => isMobileNativeChatDraftUnsaved(activeScope)
  return useSyncExternalStore(subscribeMobileNativeChatUnsavedDrafts, read, read)
}

export type MobileComposerWriter = ((text: string) => boolean) & {
  captureOrigin?: () => (text: string) => boolean
}
