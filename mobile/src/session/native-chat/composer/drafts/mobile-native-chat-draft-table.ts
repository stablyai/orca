// Every unsent draft of a chat: its own message, and an answer to each of the bot's questions. The message box
// shows one of them, and each write names the one it is for, so one's words never land in another.
import type { AgentJournalSkillRef } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from './mobile-native-chat-draft-inputs'
import { createListenerSet } from '#shared/collections/listener-set'

// Picks behave like desktop chips: user edits drop skills the text stops naming and an origin that stops leading.
type MobileNativeChatDraft = {
  text: string
  editGeneration: number
  skillOrigin?: string
  prefill?: string
  omitFromHistory?: boolean
}

/** The question a draft answers; null is the chat's own message, the only one saved to disk. */
export type MobileNativeChatDraftQuestion = string | null

const messages = new Map<string, MobileNativeChatDraft>()
const answers = new Map<string, Map<string, MobileNativeChatDraft>>()
/** The question whose answer has the box, by chat. */
const inBox = new Map<string, string>()
/** Picks of the drafts that don't have the box; the box's are with its other inputs. */
const parkedSkills = new Map<
  string,
  Map<MobileNativeChatDraftQuestion, readonly AgentJournalSkillRef[]>
>()
const listeners = createListenerSet()

export const subscribeMobileNativeChatDrafts = listeners.subscribe

export function notifyMobileNativeChatDrafts(): void {
  listeners.notify()
}

export function mobileNativeChatMessageScopes(): string[] {
  return [...messages.keys()]
}

export function readMobileNativeChatBoxQuestion(scope: string): MobileNativeChatDraftQuestion {
  return inBox.get(scope) ?? null
}

export function readMobileNativeChatDraft(
  scope: string,
  question = readMobileNativeChatBoxQuestion(scope)
): MobileNativeChatDraft | undefined {
  return question === null ? messages.get(scope) : answers.get(scope)?.get(question)
}

export function writeMobileNativeChatDraft(
  scope: string,
  draft: MobileNativeChatDraft,
  question = readMobileNativeChatBoxQuestion(scope)
): void {
  if (question === null) {
    messages.set(scope, draft)
  } else {
    answers.set(scope, (answers.get(scope) ?? new Map()).set(question, draft))
  }
}

export function readMobileNativeChatDraftSkills(
  scope: string,
  question: MobileNativeChatDraftQuestion
): readonly AgentJournalSkillRef[] {
  return question === readMobileNativeChatBoxQuestion(scope)
    ? readMobileNativeChatDraftInputs(scope).skills
    : (parkedSkills.get(scope)?.get(question) ?? [])
}

export function writeMobileNativeChatDraftSkills(
  scope: string,
  question: MobileNativeChatDraftQuestion,
  skills: readonly AgentJournalSkillRef[]
): void {
  if (question === readMobileNativeChatBoxQuestion(scope)) {
    updateMobileNativeChatDraftInputs(scope, (current) => ({ ...current, skills }))
  } else {
    parkedSkills.set(scope, (parkedSkills.get(scope) ?? new Map()).set(question, skills))
  }
}

function showInBox(scope: string, question: MobileNativeChatDraftQuestion): void {
  const leaving = readMobileNativeChatBoxQuestion(scope)
  const held = readMobileNativeChatDraftSkills(scope, leaving)
  const skills = readMobileNativeChatDraftSkills(scope, question)
  // In the box its picks can change, so the parked copy goes.
  parkedSkills.get(scope)?.delete(question)
  if (question === null) {
    inBox.delete(scope)
  } else {
    inBox.set(scope, question)
  }
  if (held.length > 0 || skills.length > 0) {
    writeMobileNativeChatDraftSkills(scope, leaving, held)
    writeMobileNativeChatDraftSkills(scope, question, skills)
  }
  notifyMobileNativeChatDrafts()
}

/** Whether words can still land in the draft they were meant for. An answer without the box may never be
 *  opened again, so its late words are refused rather than hidden there. */
export function mobileNativeChatDraftTakesWords(
  scope: string,
  question: MobileNativeChatDraftQuestion
): boolean {
  return question === null || question === readMobileNativeChatBoxQuestion(scope)
}

/** Where a refused command goes back: the answer it was typed over while that has the box, else the chat's
 *  message, since it was meant for the chat. */
export function shownMobileNativeChatDraft(
  scope: string,
  question: MobileNativeChatDraftQuestion = null
): MobileNativeChatDraftQuestion {
  return mobileNativeChatDraftTakesWords(scope, question) ? question : null
}

/** Has the box answer a question until the returned call gives it back to the chat's message. */
export function answerInMobileNativeChatBox(scope: string, question: string): () => void {
  showInBox(scope, question)
  return () => {
    if (inBox.get(scope) === question) {
      showInBox(scope, null)
    }
  }
}

/** Empties a chat that moves to another tab; its own message leaves with the picks it names, as each answer does. */
export function takeMobileNativeChatDrafts(scope: string): {
  question: MobileNativeChatDraftQuestion
  draft: MobileNativeChatDraft
  skills: readonly AgentJournalSkillRef[]
}[] {
  if (readMobileNativeChatBoxQuestion(scope) !== null) {
    showInBox(scope, null)
  }
  const message = messages.get(scope)
  const drafts = new Map<MobileNativeChatDraftQuestion, MobileNativeChatDraft>(answers.get(scope))
  if (message) {
    drafts.set(null, message)
  }
  const taken = [...drafts].map(([question, draft]) => ({
    question,
    draft,
    skills: readMobileNativeChatDraftSkills(scope, question)
  }))
  writeMobileNativeChatDraftSkills(scope, null, [])
  dropMobileNativeChatDrafts(scope)
  return taken
}

export function dropMobileNativeChatDrafts(scope: string): boolean {
  parkedSkills.delete(scope)
  answers.delete(scope)
  return [messages.delete(scope), inBox.delete(scope)].includes(true)
}

/** Whether anything is typed in a chat and not sent: its own message, or an answer, in the box or not. */
export function hasTypedMobileNativeChatText(scope: string): boolean {
  return [messages.get(scope), ...(answers.get(scope)?.values() ?? [])].some((draft) =>
    /\S/.test(typedMobileNativeChatDraft(draft)?.text ?? '')
  )
}

/** The draft unless it is prefilled words nobody touched. */
export function typedMobileNativeChatDraft(
  draft?: MobileNativeChatDraft
): MobileNativeChatDraft | undefined {
  return draft?.text === draft?.prefill ? undefined : draft
}
