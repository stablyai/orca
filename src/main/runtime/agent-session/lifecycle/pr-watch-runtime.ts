import type { TeammateHomeBots } from '../records/agent-session-record-home-names'
// Owns the host's CI-line watches apart from the chat host: they start once startup settles, so a
// PR is watched whether or not any chat was opened.

import type { PRWatchService } from '../../../github/pr-watch/pr-watch-service'
import type { PRWatchWorkspace } from '../../../github/pr-watch/pr-watch-types'
import { finishesPRActionCall } from '../../../github/pr-watch/pr-pending-actions'
import type { JournalWriterCommit } from '../../../native-chat/agent-session-journal/writing/journal-writer-changes'
import type { AgentSessionJournal } from '../../../native-chat/agent-session-journal/store/journal-store'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  openAgentSessionRecordStoreOnce,
  peekOpenedAgentSessionRecordStore
} from '../records/agent-session-record-store-slot'
import { hasPersistedStructuredAgentSessionDatabaseFile } from '../records/persisted-agent-session-database-file'
import { isHostShuttingDown } from '../../../host/host-shutdown-state'

export type PRWatchRuntimeDeps = {
  stateDirectory: string
  legacySessionTabIds: readonly string[]
  teammateHomeBots: TeammateHomeBots
  hostId: string
  logger: StructuredAgentSessionLogger
  resolveWorkspace: (workspaceId: string) => Promise<PRWatchWorkspace | 'not-git' | null>
}

let generation = 0
let admitted = false
let admittedDeps: PRWatchRuntimeDeps | null = null
let starting: Promise<void> | null = null
let running: PRWatchService | null = null
// True once the journal is verified to have no saved PR watches, pending actions, or owed deliveries.
let idleWithoutWatches = false
// A PR action finishing while a start reads the tables may have landed after those reads.
let actionFinishedWhileStarting = false

/** The open chat's journal, if any: the publication feed hands a new observer it at once. */
function openChatJournal(chatId: string): AgentSessionJournal | null {
  let journal: AgentSessionJournal | null = null
  getStructuredAgentSessionHost()?.observeConversationPublications(chatId, {
    next: (hint) => (journal ??= hint.journal),
    error: () => {}
  })?.()
  return journal
}

/** Idempotent; reuses the record store slot the chat host opens, so nothing opens twice.
 *  `admit` is the host's serving milestone; before it, other callers wait for that first start. */
export function startPRWatchRuntime(
  deps: PRWatchRuntimeDeps,
  options: { admit?: boolean } = {}
): Promise<void> {
  admitted ||= options.admit === true
  if (!admitted || isHostShuttingDown() || idleWithoutWatches) {
    return Promise.resolve()
  }
  admittedDeps = deps
  const startedIn = generation
  if (!starting) {
    actionFinishedWhileStarting = false
  }
  starting ??= (async () => {
    // Skip opening the chat journal writer/reader workers when no structured chat DB exists yet.
    if (
      !peekOpenedAgentSessionRecordStore() &&
      !(await hasPersistedStructuredAgentSessionDatabaseFile(deps.stateDirectory))
    ) {
      if (startedIn === generation) {
        starting = null
      }
      return
    }
    if (startedIn !== generation || isHostShuttingDown()) {
      return
    }
    const { store, journalDatabase } = await openAgentSessionRecordStoreOnce(
      withPRWatchRecovery({
        stateDirectory: deps.stateDirectory,
        legacySessionTabIds: [...deps.legacySessionTabIds],
        teammateHomeBots: deps.teammateHomeBots,
        hostId: deps.hostId,
        logger: deps.logger
      })
    )
    if (startedIn !== generation) {
      return
    }
    const { prWatchStorage } = await import('../../../github/pr-watch/pr-watch-storage')
    if (startedIn !== generation) {
      return
    }
    const database = prWatchStorage(journalDatabase)
    if (database.readOnly) {
      idleWithoutWatches = true
      if (startedIn === generation) {
        starting = null
      }
      return
    }
    const [watchChats, owedChats, nextAction] = await Promise.all([
      database.read({ kind: 'watch-chats' }),
      database.read({ kind: 'owed-chats' }),
      database.read({ kind: 'next', after: 0 })
    ])
    if (startedIn !== generation) {
      return
    }
    if (
      watchChats.length === 0 &&
      owedChats.length === 0 &&
      nextAction === null &&
      !actionFinishedWhileStarting
    ) {
      idleWithoutWatches = true
      if (startedIn === generation) {
        starting = null
      }
      return
    }
    const { PRWatchService: PRWatchServiceCtor } =
      await import('../../../github/pr-watch/pr-watch-service')
    if (startedIn !== generation) {
      return
    }
    const service = new PRWatchServiceCtor({
      database,
      chatExists: (chatId) => {
        const chat = store.getConversation(chatId)
        return !!chat && chat.chatMove?.state !== 'moved'
      },
      chatFence: (chatId) => {
        const chat = store.getConversation(chatId)
        return chat?.chatMove ? null : (chat?.currentFence ?? null)
      },
      // Folder workspaces have no checkout to read a PR through, so their chats get no lines.
      chatWorkspace: async (chatId) => {
        const location = store.getConversation(chatId)?.location
        if (!location) {
          return null
        }
        return location.workspaceKind === 'git-worktree'
          ? deps.resolveWorkspace(location.workspaceId).catch(() => null)
          : 'not-git'
      },
      openJournal: openChatJournal,
      logger: deps.logger
    })
    running = service
    try {
      await service.start()
    } catch (error) {
      // A partly started service holds its outcome observer and job hooks; release them before a retry.
      if (running === service) {
        service.stop()
        running = null
      }
      throw error
    }
  })().catch((error: unknown) => {
    // A stopped run's failure must not clear a newer run's start.
    if (startedIn === generation) {
      starting = null
    }
    deps.logger.warn('starting CI-line watches failed', { scope: 'pr-watch', error })
  })
  return starting
}

/** Every record-store opener's location: the store's maintenance pass then retries a failed watch start. */
export function withPRWatchRecovery<T extends object>(
  location: T
): T & { onMaintenanceTick: () => void } {
  return { ...location, onMaintenanceTick: resumePRWatchRuntime }
}

/** The journal's periodic maintenance pass retries an admitted start that failed; a no-op otherwise. */
function resumePRWatchRuntime(): void {
  if (admittedDeps && !running && !starting) {
    void startPRWatchRuntime(admittedDeps)
  }
}

/** Before the journal database closes; the next start rebuilds from the saved tables. */
export function stopPRWatchRuntime(): void {
  generation += 1
  running?.stop()
  running = null
  starting = null
  idleWithoutWatches = false
}

export function observePRWatchCommittedRows(
  sessionId: string,
  journal: AgentSessionJournal,
  rows: JournalWriterCommit | undefined
): void {
  if (starting && !running) {
    actionFinishedWhileStarting ||= finishesPRActionCall(rows)
  }
  if (!running && !starting && admittedDeps) {
    if (idleWithoutWatches) {
      if (!finishesPRActionCall(rows)) {
        return
      }
      idleWithoutWatches = false
    }
    resumePRWatchRuntime()
  }
  // Before watches start, captured obligations simply wait in their table for the first drain.
  running?.observeCommittedRows(sessionId, journal, rows)
}
