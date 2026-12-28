// Whether the agent an owner's answer was mailed to still runs: a terminal agent by the launch it proved,
// a chat by its Orca session. Orca can miss an asker's end while it is down, so this is checked again.
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  takeBackUnreadAnswers,
  withdrawAnswersOfGoneAskers,
  type AnsweredAsker
} from '../db/owner-messages/owner-answer-withdrawal'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { AskingAgentIdentity } from '../terminal-authority/asking-agent-confirmation'
import {
  inventoryListedHost,
  type TerminalInventoryScope
} from '../terminal-authority/runtime-restored-orchestration-authority-sweep'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../addressing/session-lineage/structured-session-lineage'

export type AskerReaders = {
  confirmAgent(
    paneKey: string,
    identity: AskingAgentIdentity,
    handleForPane: (paneKey: string) => string | null
  ): string | null
  handleForPane(paneKey: string): string | null
}

/** Whether the chat that asked has ended: deleted, or cleared into a new session, which is a new agent as
 *  a new launch in a pane is. Undefined while the chats cannot be read yet. */
export function askingChatEnded(sessionId: string): boolean | undefined {
  const host = getStructuredAgentSessionHost()
  // A deleted chat has no record to walk, so its deletion is what proves it ended.
  if (host?.deps.store.deletedChats.hasSession(sessionId)) {
    return true
  }
  const running = resolveLineageRunningSession(readAgentSessionRecordStore(), sessionId)
  if (!host || running.kind === 'unverifiable') {
    return undefined
  }
  return !host.deps.store.getConversation(sessionId) || running.sessionId !== sessionId
}

function isTerminalAsker(asker: AnsweredAsker): boolean {
  return Boolean(asker.pane_key && asker.asker_incarnation && asker.asker_launch_hash)
}

export function askerStillRuns(read: AskerReaders, asker: AnsweredAsker): boolean {
  if (isTerminalAsker(asker)) {
    return (
      read.confirmAgent(
        asker.pane_key!,
        { processIncarnation: asker.asker_incarnation!, launchTokenHash: asker.asker_launch_hash },
        read.handleForPane
      ) !== null
    )
  }
  return asker.orca_session_id ? askingChatEnded(asker.orca_session_id) !== true : true
}

export type TerminalListing = {
  hostListed: (hostId: string) => boolean
  livePtyIds: ReadonlySet<string>
}

/** A terminal asker the listing proves ended: its process is gone, or its pane is back and runs another
 *  launch. A pane Orca has not restored yet proves nothing. */
function terminalAskerEnded(read: AskerReaders, asker: AnsweredAsker, listing: TerminalListing) {
  if (!listing.hostListed(asker.asker_host ?? LOCAL_EXECUTION_HOST_ID)) {
    return false
  }
  const incarnation = asker.asker_incarnation!
  const ptyId = incarnation.slice(0, incarnation.lastIndexOf(':'))
  if (!listing.livePtyIds.has(ptyId)) {
    return true
  }
  return read.handleForPane(asker.pane_key!) !== null && !askerStillRuns(read, asker)
}

/** Withdraws, and reopens for the owner, the unread answers of askers that ended. A terminal asker is
 *  judged only on a host whose terminals were just listed, so a host Orca cannot reach yet takes
 *  nothing back. */
export function sweepEndedAskers(
  db: OrchestrationDb,
  read: AskerReaders,
  listing: TerminalListing
): number {
  return withdrawAnswersOfGoneAskers(db, (asker) =>
    isTerminalAsker(asker)
      ? terminalAskerEnded(read, asker, listing)
      : asker.orca_session_id !== null && askingChatEnded(asker.orca_session_id) === true
  )
}

/** After a terminal listing: the launches it found gone take their answers back, and so does any asker
 *  on a listed host that no longer runs, which a failed withdrawal or a restart left answered. */
export function takeBackAnswersAfterInventory(
  db: OrchestrationDb | null,
  read: AskerReaders,
  retired: readonly { processIncarnation: string }[],
  inventory: TerminalInventoryScope & { allLivePtyIds: ReadonlySet<string> }
): void {
  if (!db) {
    return
  }
  try {
    for (const receipt of retired) {
      takeBackUnreadAnswers(db, {}, receipt)
    }
    sweepEndedAskers(db, read, {
      hostListed: (hostId) => inventoryListedHost(inventory, hostId),
      livePtyIds: inventory.allLivePtyIds
    })
  } catch (error) {
    console.warn('[orchestration] failed to take back answers of ended agents', error)
  }
}
