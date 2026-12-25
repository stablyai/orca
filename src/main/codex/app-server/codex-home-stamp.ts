import { createHash } from 'node:crypto'
import type { CodexHomeContext } from '../../../shared/bots/bot-codex-home-context'

export function codexHomeStamp({ model, window, compact }: CodexHomeContext): string {
  return createHash('sha256')
    .update(JSON.stringify([model, window, compact]))
    .digest('hex')
}
