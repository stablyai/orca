import { createHash } from 'node:crypto'

/** The upload folder stored content goes in: same bytes, same folder. The key holds the UTC day, so a
 *  reused folder is at most a day old and the sweep cannot have marked it. Without the day, a caller
 *  may only write where no folder exists yet. */
export function attachmentContentUploadId(bytes: Buffer, acrossDays = false): string {
  const hash = createHash('sha256').update(bytes)
  const day = Math.floor(Date.now() / (24 * 60 * 60 * 1000))
  const digest = (acrossDays ? hash : hash.update(`:${day}`)).digest('hex')
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    digest.slice(12, 16),
    digest.slice(16, 20),
    digest.slice(20, 32)
  ].join('-')
}
