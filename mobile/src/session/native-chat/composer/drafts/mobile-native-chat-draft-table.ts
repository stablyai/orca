// The words in each chat's message box, and the chat's own words set aside while the box answers a bot's question.
import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import {
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from './mobile-native-chat-draft-inputs'

// Picks behave like desktop chips: user edits drop skills the text stops naming and an origin that stops leading.
export type MobileNativeChatDraft = {
  text: string
  editGeneration: number
  skillOrigin?: string
  prefill?: string
}

type Words = { draft: MobileNativeChatDraft | undefined; skills: readonly AgentJournalSkillRef[] }

export const mobileNativeChatBoxDrafts = new Map<string, MobileNativeChatDraft>()
const setAside = new Map<string, Words>()
/** Unsent answers by chat, then question, so closing one by mistake loses nothing. */
const unsentAnswers = new Map<string, Map<string, Words>>()

const listeners = new Set<() => void>()

export function subscribeMobileNativeChatDrafts(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function notifyMobileNativeChatDrafts(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** The chat's own words, whether or not an answer has the box. Only these are saved. */
export function readMobileNativeChatOwnDraft(scope: string): MobileNativeChatDraft | undefined {
  const aside = setAside.get(scope)
  return aside ? aside.draft : mobileNativeChatBoxDrafts.get(scope)
}

export function writeMobileNativeChatOwnDraft(scope: string, draft: MobileNativeChatDraft): void {
  const aside = setAside.get(scope)
  if (aside) {
    aside.draft = draft
  } else {
    mobileNativeChatBoxDrafts.set(scope, draft)
  }
}

export function readMobileNativeChatOwnSkills(scope: string): readonly AgentJournalSkillRef[] {
  return (setAside.get(scope) ?? readMobileNativeChatDraftInputs(scope)).skills
}

export function writeMobileNativeChatOwnSkills(
  scope: string,
  skills: readonly AgentJournalSkillRef[]
): void {
  const aside = setAside.get(scope)
  if (aside) {
    aside.skills = skills
  } else {
    updateMobileNativeChatDraftInputs(scope, (current) => ({ ...current, skills }))
  }
}

function fillBox(scope: string, words: Words | undefined): void {
  const editGeneration = (mobileNativeChatBoxDrafts.get(scope)?.editGeneration ?? 0) + 1
  mobileNativeChatBoxDrafts.set(scope, { text: '', ...words?.draft, editGeneration })
  updateMobileNativeChatDraftInputs(scope, (current) => ({
    ...current,
    skills: words?.skills ?? []
  }))
}

/** Gives the box to an answer, with what was typed for that question before, until the returned call gives
 *  it back to the chat. */
export function answerInMobileNativeChatBox(scope: string, question: string): () => void {
  const aside: Words = {
    draft: mobileNativeChatBoxDrafts.get(scope),
    skills: readMobileNativeChatDraftInputs(scope).skills
  }
  setAside.set(scope, aside)
  fillBox(scope, unsentAnswers.get(scope)?.get(question))
  notifyMobileNativeChatDrafts()
  return () => {
    // Its chat was closed, or it was given back already.
    if (setAside.get(scope) !== aside) {
      return
    }
    const answers = unsentAnswers.get(scope) ?? new Map<string, Words>()
    unsentAnswers.set(scope, answers)
    const draft = mobileNativeChatBoxDrafts.get(scope)
    if (draft?.text.trim()) {
      answers.set(question, { draft, skills: readMobileNativeChatDraftInputs(scope).skills })
    } else {
      answers.delete(question)
    }
    setAside.delete(scope)
    fillBox(scope, aside)
    notifyMobileNativeChatDrafts()
  }
}

export function dropMobileNativeChatDraftWords(scope: string): boolean {
  setAside.delete(scope)
  unsentAnswers.delete(scope)
  return mobileNativeChatBoxDrafts.delete(scope)
}
