import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import type { CodexHistoryRoot } from './journal-codex-history-placement'
import { projectCodexHistoryTurn } from '../../../codex/history/journal-views/codex-history-projection'

export type CodexHistoryTurn = {
  id: string
  root?: CodexHistoryRoot
  complete: boolean
  source: Record<string, unknown>
  userItemId?: string
}

export function codexHistoryTurnEnded(turn: CodexHistoryTurn | undefined): boolean {
  return Boolean(
    turn && ['completed', 'failed', 'interrupted'].includes(String(turn.source.status))
  )
}

export function codexHistoryTurnRow(
  turn: CodexHistoryTurn,
  segment: string,
  identity: JournalReplacementItem['identity'],
  retained: JournalReplacementItem | undefined
): JournalReplacementItem | null {
  if (!turn.root && !retained) {
    return null
  }
  const opener = retained?.body.kind === 'turn' ? retained.body.userItemId : undefined
  return {
    identity,
    body: projectCodexHistoryTurn(
      segment,
      turn.source,
      turn.userItemId ?? opener,
      identity.provider === 'legacy' && identity.agent === 'trae' && !codexHistoryTurnEnded(turn)
    ),
    ownerFence: 0,
    turnScope: { kind: 'thread' }
  }
}

export function codexHistoryForkTip(
  turn: CodexHistoryTurn | undefined,
  rows: JournalReplacementItem[],
  turnItemId: string | undefined
): string[] {
  if (!turn?.complete || !codexHistoryTurnEnded(turn) || !turnItemId) {
    return []
  }
  return rows
    .filter(
      (row) =>
        agentJournalItemKey(row.identity) === turnItemId ||
        (row.turnScope?.kind === 'turn' && row.turnScope.turnItemId === turnItemId)
    )
    .map((row) => agentJournalItemKey(row.identity))
}
