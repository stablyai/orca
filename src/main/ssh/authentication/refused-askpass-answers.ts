import { createHmac, randomBytes } from 'node:crypto'

const digestKey = randomBytes(32)
/** Outlives an explicit Connect, so the user's helper cannot send a refused answer again. Never saved. */
const refusedAnswers = new Map<string, Set<string>>()

export function digestAskpassAnswer(prompt: string, answer: string): string {
  return createHmac('sha256', digestKey)
    .update(JSON.stringify([prompt, answer]))
    .digest('base64')
}

export function recordRefusedAskpassAnswer(targetId: string, digest: string): void {
  refusedAnswers.set(targetId, (refusedAnswers.get(targetId) ?? new Set()).add(digest))
}

export function isRefusedAskpassAnswer(targetId: string, digest: string): boolean {
  return refusedAnswers.get(targetId)?.has(digest) === true
}

/** The host accepted the answer after all, for example once the account was unlocked. */
export function forgetRefusedAskpassAnswer(targetId: string, digest: string): void {
  refusedAnswers.get(targetId)?.delete(digest)
}
