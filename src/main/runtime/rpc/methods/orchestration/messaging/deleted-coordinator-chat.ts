// A Run's coordinating chat that was deleted: its Run still names it, so a worker's new ask there
// has no reader. A Chat `/new` replaced isn't counted: nothing durable tells it from a bot's live
// thread chats, so its open asks are told at the reset instead.
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { sharedRunChats } from '../../../../orchestration/db/runs/shared-run-coordinators'
import type { RunRow } from '../../../../orchestration/db/orchestration-records'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

/** The Run's coordinating chats that were deleted; empty when they may still read, or when the
 *  chats can't be read yet (a later ask, or the coordinator's own edges, decide then). */
export function deletedCoordinatorChats(db: OrchestrationDb, run: RunRow): string[] {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return []
  }
  const coordinator = currentRunCoordinatorOrcaSessionId(run)
  const chats = run.shared ? sharedRunChats(db, run.id) : coordinator ? [coordinator] : []
  return chats.filter((chat) => !host.deps.store.getConversation(chat))
}
