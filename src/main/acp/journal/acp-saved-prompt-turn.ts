import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { acpPromptTurnId, type AcpPromptOpening } from '../timeline/acp-prompt-turns'
import type { AcpStructuredLane } from './acp-structured-lane'

/** A prompt turn an earlier app saved, which a kept agent carries on, opens no row again: the lane
 *  is told it is open, so mail sent meanwhile can join it. */
export function adoptSavedAcpPromptTurn(
  lane: Pick<AcpStructuredLane, 'adoptTurn'>,
  clientMessageId: string,
  at: number,
  [compactionTurn, saved]: AcpPromptOpening
): void {
  if (compactionTurn === undefined && saved === true) {
    lane.adoptTurn(acpPromptTurnId(clientMessageId), agentJournalSubmissionKey(clientMessageId), at)
  }
}
