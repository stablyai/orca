import { createHash } from 'node:crypto'
import type { AgentJournalPosition } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { compareAgentJournalPositions } from '../../../../shared/agent-session/journal/agent-session-journal-position'
import type { CodexHistoryJournalView } from './codex-history-journal-view'

export function codexHelperSettlement(
  threadId: string,
  kind: 'finished' | 'limit' | 'progress' | 'live' | 'queue' | 'ancestry' = 'finished'
): string {
  return `codex-helper-${kind}:${createHash('sha256').update(threadId).digest('hex')}`
}

/**
 * A helper has no turn rows: its turns read settled are those before its latest, except around
 * each running tool row (its key names no turn, so the turns its position falls between are read
 * again until it ends). Turns with only tool rows aren't known, so they are always read.
 */
export function helperView(input: {
  epoch: string
  limited?: string
  known: ReadonlySet<string>
  assistants: ReadonlySet<string>
  latest: string | null
  latestPosition: AgentJournalPosition | null
  hasRows: boolean
  running: readonly AgentJournalPosition[]
  starts: ReadonlyMap<string, AgentJournalPosition>
}): CodexHistoryJournalView {
  const { known, latest, running, starts, ...rest } = input
  const ordered = [...starts].sort(([, a], [, b]) => compareAgentJournalPositions(a, b))
  const open = new Set<string>()
  for (const position of running) {
    // The first turn starting after it, by binary search: each row costs log T.
    let low = 0,
      high = ordered.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (compareAgentJournalPositions(ordered[mid]![1], position) > 0) {
        high = mid
      } else {
        low = mid + 1
      }
    }
    for (const [turnId] of ordered.slice(Math.max(0, low - 1), low + 1)) {
      open.add(turnId)
    }
  }
  return {
    ...rest,
    known,
    latest,
    nativePromptKeys: new Set(),
    unresolvedIds: new Set(),
    terminal: new Set([...known].filter((id) => id !== latest && !open.has(id))),
    openTools: open,
    // A backfilled older turn's rows land after a newer one's: only Codex's order tells which settled.
    newestOpen: true,
    importedAt: null,
    unresolvedOrigin: false
  }
}
