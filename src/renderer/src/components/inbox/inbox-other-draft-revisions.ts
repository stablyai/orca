// The wording of a question each typed Other answer was started on, kept past a remount of its card beside the
// draft the draft store keeps. A draft with no entry here (the app restarted) has an unknown wording.
const startedOn = new Map<string, number>()

export const otherDraftRevision = (questionId: string): number | null =>
  startedOn.get(questionId) ?? null

export function rememberOtherDraftRevision(questionId: string, revision: number): void {
  startedOn.set(questionId, revision)
}
