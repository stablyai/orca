// Match discovered Codex rollout filenames to their owning thread.
import { basename } from 'node:path'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'

export function rolloutMatchesThread(path: string, sessionId: string): boolean {
  const name = basename(path)
    .toLowerCase()
    .replace(/\.jsonl(?:\.zst)?$/, '')
  return (
    codexPhysicalRolloutId(path) !== null &&
    (name.endsWith(`-${sessionId}`) || name.split('_')[0]?.endsWith(`-${sessionId}`) === true)
  )
}
