// One restart offer for a person to act on: cut chats, and terminal workers a reboot or daemon crash took
// while Resume work on restart was off. Ids name a chat or an offered worker's Dispatch, never both.

import type { TerminalWorkerRestartOffers } from '../../../../orchestration/workers/restart-resume/terminal-worker-restart-offers'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  restartRowsFor,
  type StructuredAgentSessionRestartAudience,
  type StructuredAgentSessionResumeCandidate
} from '../../../../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-set'
import type { StructuredAgentSessionRestartResume } from '../../../../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-contract'

type OfferHost = Pick<StructuredAgentSessionHost, 'restartResume'>

/** The ids that name workers rather than chats, and of those the offers this client may act on. */
function partition(
  workerOffers: TerminalWorkerRestartOffers,
  ids: readonly string[] | undefined,
  audience: StructuredAgentSessionRestartAudience | undefined
): { chats: string[] | undefined; workers: string[] } {
  const offered = workerOffers.list()
  const shown = restartRowsFor(offered, audience).map((row) => row.sessionId)
  if (ids === undefined) {
    return { chats: undefined, workers: shown }
  }
  const owned = workerOffers.owned(ids)
  const visible = new Set(shown)
  const hidden = new Set(offered.map((row) => row.sessionId).filter((id) => !visible.has(id)))
  // A worker id whose offer ended since it was shown is refused, never read as a chat; one this
  // client is not shown is left alone.
  return {
    chats: ids.filter((id) => !owned.includes(id)),
    workers: owned.filter((id) => !hidden.has(id))
  }
}

export async function listRestartOffers(
  workerOffers: TerminalWorkerRestartOffers,
  host: OfferHost,
  audience: StructuredAgentSessionRestartAudience | undefined
): Promise<StructuredAgentSessionResumeCandidate[]> {
  return [
    ...(await host.restartResume.list(audience)),
    ...restartRowsFor(workerOffers.list(), audience)
  ]
}

export async function dismissRestartOffers(
  workerOffers: TerminalWorkerRestartOffers,
  host: OfferHost,
  ids: readonly string[] | undefined,
  audience: StructuredAgentSessionRestartAudience | undefined
): Promise<number> {
  const { chats, workers } = partition(workerOffers, ids, audience)
  const dismissedChats =
    chats === undefined || chats.length > 0 ? await host.restartResume.dismiss(chats, audience) : 0
  return dismissedChats + workerOffers.dismiss(workers)
}

export async function continueRestartOffers(
  workerOffers: TerminalWorkerRestartOffers,
  host: OfferHost,
  ids: readonly string[] | undefined,
  owner: string,
  audience: StructuredAgentSessionRestartAudience | undefined,
  showTabs: (sessionIds: ReadonlySet<string>) => void
): Promise<Awaited<ReturnType<StructuredAgentSessionRestartResume['continueAfterRestart']>>> {
  const { chats, workers } = partition(workerOffers, ids, audience)
  type Answer = Awaited<ReturnType<StructuredAgentSessionRestartResume['continueAfterRestart']>>
  const none: Answer = { resumed: [], continued: [] }
  const [answer, resumedWorkers] = await Promise.all([
    chats === undefined || chats.length > 0
      ? host.restartResume.continueAfterRestart(chats, owner, audience)
      : Promise.resolve(none),
    workerOffers.continue(workers)
  ])
  const resumedChatIds = new Set([
    ...answer.resumed.flatMap((row) => (row.outcome === 'resumed' ? [row.sessionId] : [])),
    ...answer.continued.flatMap((row) => (row.outcome === 'continued' ? [row.sessionId] : []))
  ])
  if (resumedChatIds.size > 0) {
    showTabs(resumedChatIds)
  }
  return {
    ...answer,
    continued: [...answer.continued, ...resumedWorkers],
    // What is left to offer is read after both settled, so a resumed worker is no longer listed.
    sessions: await listRestartOffers(workerOffers, host, audience),
    failed: answer.failed ?? (await host.restartResume.listFailures(audience))
  }
}
