import { closeBotSession } from './bot-chat-session'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { retireCapturedStructuredSessionSurface } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import { structuredSessionCloseSettled } from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import {
  holdRunChatClosePublication,
  revokeRunChatClosePublications,
  runChatClosePublicationClaimed
} from '../runtime/agent-session/agent-session-publication-fence'
import { installRunChatCloseWriteNotice } from '../runtime/orchestration/db/bot-requests/run-chat-close-write-notice'
import { deliverReopenedChatMail } from '../runtime/orchestration/mailbox/notifications/reopened-chat-mail'
import { JournalIndeterminateWriteError } from '../native-chat/agent-session-journal/journal-sql-owner'

function continuesHere(rootId: string, sessionId: string): boolean {
  const lineage = resolveLineageRunningSession(readAgentSessionRecordStore(), rootId)
  return lineage.kind === 'here' && lineage.sessionId === sessionId
}

export async function closeRunChat(
  runtime: OrcaRuntimeService,
  rootId: string,
  admit: () => boolean,
  beforeRetire: () => Promise<(() => boolean) | null>,
  hasCompatibleWriters: () => boolean
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (!host || !hasCompatibleWriters()) {
    return false
  }
  const lineage = resolveLineageRunningSession(readAgentSessionRecordStore(), rootId)
  if (lineage.kind !== 'here') {
    return false
  }
  const { sessionId } = lineage
  const db = runtime.getOrchestrationDb()
  const generation = runtime.runChatWriterGeneration()
  const sameWriter = () =>
    generation === runtime.runChatWriterGeneration() && db === runtime.getExistingOrchestrationDb()
  installRunChatCloseWriteNotice(db.db)
  const sends = () => host.deps.store.admittedSendCount(sessionId)
  const startingCount = sends()
  const current = () =>
    host === getStructuredAgentSessionHost() &&
    sameWriter() &&
    continuesHere(rootId, sessionId) &&
    sends() === startingCount &&
    hasCompatibleWriters()
  const outcome = await closeBotSession(runtime, sessionId, {
    admitClose: (work) => work.state === 'idle' && current() && admit(),
    retireSurface: async (authority, id, surface, tabRuntime) => {
      const publication = holdRunChatClosePublication(lineage.lineage)
      if (!publication) {
        return { committed: false }
      }
      const closeDb = db.onClose(revokeRunChatClosePublications)
      let unconfirmed = false
      let rolledBack = false
      const redrive = () => {
        deliverReopenedChatMail(runtime, id)
        void runtime.botItems
          .sendOwedMail()
          .catch((error: unknown) =>
            console.warn('[bots] retrying item mail after a refused automatic close failed', error)
          )
      }
      const adoptReplacement = () => {
        const next = getStructuredAgentSessionHost()
        if (!unconfirmed || !next || next === host) {
          return
        }
        const sameRoot =
          next.deps.journalDatabase.stateDirectory === authority.deps.journalDatabase.stateDirectory
        if (sameRoot && (next.deps.store.readOnly || !next.deps.store.getConversation(id))) {
          return
        }
        publication.release()
        changeHost()
        if (
          sameRoot &&
          sameWriter() &&
          continuesHere(rootId, id) &&
          (next.deps.store.isSessionTabVisible(id) || next.deps.store.isSessionInBackground(id))
        ) {
          redrive()
        }
      }
      const changeHost = onStructuredAgentSessionHostChanged(() => {
        revokeRunChatClosePublications()
        adoptReplacement()
      })
      try {
        const check = await beforeRetire()
        const result =
          check && structuredSessionCloseSettled(id)
            ? await retireCapturedStructuredSessionSurface(
                authority,
                id,
                surface,
                tabRuntime,
                false,
                () => current() && check(),
                publication.fence
              )
            : { committed: false }
        if (!result.committed && runChatClosePublicationClaimed(id)) {
          unconfirmed = true
          try {
            const { sessionTabs } = await authority.deps.journalDatabase.loadRecords()
            const openInJournal =
              !!sessionTabs &&
              (sessionTabs.tabIdFor(id) !== undefined || sessionTabs.isInBackground(id))
            rolledBack =
              !('error' in result && result.error instanceof JournalIndeterminateWriteError) &&
              openInJournal &&
              host === getStructuredAgentSessionHost() &&
              sameWriter() &&
              continuesHere(rootId, id) &&
              (authority.deps.store.isSessionTabVisible(id) ||
                authority.deps.store.isSessionInBackground(id))
            unconfirmed = !rolledBack
          } catch {
            // Hold until authority changes when the writer and reader cannot establish the outcome.
          }
        }
        return result
      } finally {
        closeDb()
        if (!unconfirmed) {
          changeHost()
          publication.release()
        } else {
          adoptReplacement()
        }
        if (rolledBack) {
          redrive()
        }
      }
    }
  })
  return outcome.stopped
}
