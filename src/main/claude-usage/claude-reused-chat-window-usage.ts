import { readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import { readClaudeUsageScanFile } from './transcript-record-parser'
import { aggregateClaudeUsage } from './usage-aggregation'
import { attributeClaudeUsageTurns } from './worktree-attribution'
import type { ClaudeUsageParsedTurn, ClaudeUsageSession } from './types'

/**
 * Usage of only the turns a reused chat's session logged inside one run's window, so runs that
 * share the session never count the same turn twice. Null when none can be dated into the window.
 */
export async function readClaudeReusedChatWindowUsage(
  pinned: Pick<ClaudeUsageSession, 'sessionId' | 'lastCwd'>,
  window: { startedAt: number; completedAt: number }
): Promise<ClaudeUsageSession | null> {
  const { sessionId } = pinned
  const transcript = await resolveSessionFilePath('claude', sessionId, {
    hostOnly: true,
    ...(pinned.lastCwd ? { cwd: pinned.lastCwd } : {})
  })
  if (!transcript) {
    return null
  }
  // Subagent turns are logged beside the transcript under the parent's session id.
  const subagentDir = join(dirname(transcript), sessionId, 'subagents')
  const subagentNames = await readdir(subagentDir).catch(() => [])
  const files = [
    transcript,
    ...subagentNames
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => join(subagentDir, name))
  ]
  const turns: ClaudeUsageParsedTurn[] = []
  for (const file of files) {
    for (const turn of (await readClaudeUsageScanFile(file)).turns) {
      if (turn.sessionId !== sessionId) {
        continue
      }
      const at = Date.parse(turn.timestamp)
      if (!Number.isFinite(at)) {
        return null
      }
      if (at >= window.startedAt && at <= window.completedAt) {
        turns.push(turn)
      }
    }
  }
  const { sessions } = aggregateClaudeUsage(await attributeClaudeUsageTurns(turns, new Map()))
  return sessions[0] ?? null
}
