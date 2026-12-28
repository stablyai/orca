// What the owner typed for a question, kept outside its row: a row scrolled away or a failed send keeps it.
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

type QuestionDraft = {
  text: string
  /** The wording the text was started on; text typed for an older one is held back once. */
  revision: number
}

// By computer and id: two computers may hold a question of the same id.
const drafts = new Map<string, QuestionDraft>()

export const questionDraftKey = (hostId: ExecutionHostId, id: string): string =>
  `${hostId}\u0000${id}`

export function questionDraft(key: string): QuestionDraft | undefined {
  return drafts.get(key)
}

/** Empty text forgets it; the first words remember the wording they were typed for. */
export function keepQuestionDraft(key: string, text: string, revision: number): void {
  if (!text) {
    drafts.delete(key)
    return
  }
  drafts.set(key, { text, revision: drafts.get(key)?.revision ?? revision })
}

export function rebaseQuestionDraft(key: string, revision: number): void {
  const draft = drafts.get(key)
  if (draft) {
    drafts.set(key, { ...draft, revision })
  }
}

export function forgetQuestionDraft(key: string): void {
  drafts.delete(key)
}
