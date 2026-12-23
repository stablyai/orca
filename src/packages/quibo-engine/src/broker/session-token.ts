import { createHash, randomBytes } from 'node:crypto'

/** The redaction rules know this prefix. */
export const newSessionToken = (): string => `qbs_${randomBytes(32).toString('base64url')}`

// 256 random bits, so a fast unsalted hash cannot be guessed back.
export const hashSessionToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex')
