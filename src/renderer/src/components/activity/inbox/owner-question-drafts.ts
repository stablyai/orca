// What the owner typed for a question, kept outside its row: a row scrolled away or a failed send keeps it.
type QuestionDraft = {
  text: string
  /** The wording the text was started on; text typed for an older one is held back once. */
  revision: number
}

const drafts = new Map<string, QuestionDraft>()

export function questionDraft(id: string): QuestionDraft | undefined {
  return drafts.get(id)
}

/** Empty text forgets it; the first words remember the wording they were typed for. */
export function keepQuestionDraft(id: string, text: string, revision: number): void {
  if (!text) {
    drafts.delete(id)
    return
  }
  drafts.set(id, { text, revision: drafts.get(id)?.revision ?? revision })
}

export function rebaseQuestionDraft(id: string, revision: number): void {
  const draft = drafts.get(id)
  if (draft) {
    drafts.set(id, { ...draft, revision })
  }
}

export function forgetQuestionDraft(id: string): void {
  drafts.delete(id)
}
