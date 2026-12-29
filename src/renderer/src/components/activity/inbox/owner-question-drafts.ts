import type { ExecutionHostId } from '#shared/execution-host/execution-host'

type QuestionDraft = {
  text: string
  revision: number
}

const drafts = new Map<string, QuestionDraft>()

export const questionDraftKey = (hostId: ExecutionHostId, id: string): string =>
  `${hostId}\u0000${id}`

export function questionDraft(key: string): QuestionDraft | undefined {
  return drafts.get(key)
}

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
