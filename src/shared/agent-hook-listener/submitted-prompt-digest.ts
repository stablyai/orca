import { createHash } from 'node:crypto'

/** A hook label can fold lines or cut off text. Compare only the original submission. */
export function submittedPromptDigest(prompt: unknown): string | undefined {
  const text = typeof prompt === 'string' ? prompt.trim() : ''
  return text ? createHash('sha256').update(text).digest('hex') : undefined
}
