import type { TeammateHomeBots } from './agent-session-record-home-names'
import { sessionCrewChanges } from '../../orchestration/crew/crew-changes'
// Launch admission opens the single-writer store before chat-host installation; both must reuse this instance.

import { lstatSync } from 'node:fs'
import { isHostShuttingDown } from '../../../host/host-shutdown-state'
import { hasStartupJournalFiles } from './persisted-agent-session-database-file'
import {
  journalDatabasePath,
  journalDomainDatabasePath
} from '../../../native-chat/agent-session-journal/database/journal-host-database'
import { journalDatabaseHoldsAgentSessions } from '../../../native-chat/agent-session-journal/database/journal-database-saved-chats'
import type { AgentSessionRecordStore } from './agent-session-record-store'
import type { JournalSqlDatabase } from '../../../native-chat/agent-session-journal/database/journal-sql-database'
import type { openStructuredAgentSessionSqlJournalDatabase } from '../installation/structured-agent-session-journal-open'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { setAgentProcessChatReader } from '../../../memory/agent-process-registry'

export type AgentSessionRecordStoreLocation = {
  stateDirectory: string
  hostId: string
  logger: StructuredAgentSessionLogger
  legacySessionTabIds: readonly string[]
  /** The bots whose share rows title teammates' Homes; the store reads them from its first read on. */
  teammateHomeBots: TeammateHomeBots
  maintenanceAfter?: Promise<void>
  /** Required: whichever opener wins the once-slot owns the store's maintenance pass for every later caller. */
  onMaintenanceTick: () => void
} & Pick<
  Parameters<typeof openStructuredAgentSessionSqlJournalDatabase>[0],
  'writerPath' | 'readerPath'
>

export type OpenedAgentSessionRecordStore = {
  hasSavedChats: boolean
  journalDatabase: JournalSqlDatabase
  store: AgentSessionRecordStore
}

type RecordStoreSlot = {
  stateDirectory: string
  opened: Promise<OpenedAgentSessionRecordStore>
  /** Active startup phase while `opened` is pending, for timeout diagnostics. */
  progress: { stage: string | null }
  /** Nonawaiting readers can inspect the store only after open resolves. */
  store?: AgentSessionRecordStore
  database?: JournalSqlDatabase
  retire?: (opened: OpenedAgentSessionRecordStore | null) => Promise<void>
  retiring?: Promise<void>
}

let opening: RecordStoreSlot | null = null
let retirementGeneration = 0
const pendingDatabaseClose = new Set<JournalSqlDatabase>()

/** Keep failed standalone/open-failure closes owned until a later stop or open retries them. */
export async function closeAgentSessionRecordStoreDatabase(
  database?: JournalSqlDatabase
): Promise<void> {
  if (database) {
    pendingDatabaseClose.add(database)
  }
  for (const pending of pendingDatabaseClose) {
    await pending.close()
    pendingDatabaseClose.delete(pending)
  }
}

/** An asynchronous startup probe must not resurrect a retired store. */
export async function openPersistedAgentSessionRecordStore(
  location: AgentSessionRecordStoreLocation
): Promise<boolean> {
  const generation = retirementGeneration
  if (
    !(await hasStartupJournalFiles(location.stateDirectory)) ||
    isHostShuttingDown() ||
    generation !== retirementGeneration ||
    opening?.retire
  ) {
    return false
  }
  const opened = await openAgentSessionRecordStoreOnce(location)
  return generation === retirementGeneration && !isHostShuttingDown() && opened.hasSavedChats
}

export function openAgentSessionRecordStoreOnce(
  location: AgentSessionRecordStoreLocation
): Promise<OpenedAgentSessionRecordStore> {
  if (opening) {
    if (opening.retire) {
      return finishRetirement(opening).then(() => openAgentSessionRecordStoreOnce(location))
    }
    // One process serves one profile; refuse location changes instead of opening a divergent second writer.
    if (opening.stateDirectory !== location.stateDirectory) {
      return Promise.reject(new Error('agent_session_record_store_location_changed'))
    }
    return opening.opened
  }
  const progress: { stage: string | null } = { stage: 'starting' }
  const slot: RecordStoreSlot = {
    stateDirectory: location.stateDirectory,
    progress,
    opened: openRecordStore(location, (stage) => {
      progress.stage = stage
    }).then(
      (opened) => {
        progress.stage = null
        if (opened.journalDatabase.readOnly) {
          location.logger.warn(
            'old chat journal: not checked (store uses a newer schema; opened read-only)',
            {
              scope: 'old-chat-history-cleanup-open'
            }
          )
        }
        slot.database = opened.journalDatabase
        if (!slot.retire) {
          slot.store = opened.store
          // A startup opener holds background maintenance until its host's listening milestone.
          void Promise.resolve(location.maintenanceAfter).then(() => {
            if (!slot.retire) {
              void opened.journalDatabase
                .startMaintenance()
                .then(
                  () => import('../../../native-chat/agent-session-journal/forks/chat-move-file')
                )
                .then(({ clearLeftTransfers }) =>
                  slot.retire ? undefined : clearLeftTransfers(location.stateDirectory)
                )
                .catch((error: unknown) =>
                  location.logger.warn('clearing files of an ended chat move failed', {
                    scope: 'chat-move-leftovers',
                    error
                  })
                )
            }
          })
        } else {
          opened.journalDatabase.stopMaintenance()
        }
        if (opening === slot && !slot.retire) {
          sessionCrewChanges.notify(new Set(['topology', 'records']))
        }
        return opened
      },
      (error: unknown) => {
        progress.stage = null
        // Failed opens must leave the next caller able to retry.
        if (opening === slot && !slot.retire) {
          opening = null
        }
        throw error
      }
    )
  }
  opening = slot
  return slot.opened
}

export function describeAgentSessionRecordStoreOpenStage(): string | null {
  return opening?.progress.stage ?? null
}

export function peekOpenedAgentSessionRecordStore(): AgentSessionRecordStore | null {
  return opening?.store ?? null
}

// The Resource Manager names a chat's row from its record, read only for chats with a live process.
setAgentProcessChatReader((agentSessionId) => {
  const record = peekOpenedAgentSessionRecordStore()?.getRecord(agentSessionId)
  return record
    ? {
        worktreeId: record.location.workspaceId,
        agent: record.provider,
        name: record.conversationName ?? null
      }
    : null
})

async function openRecordStore(
  location: AgentSessionRecordStoreLocation,
  setStage: (stage: string) => void
): Promise<OpenedAgentSessionRecordStore> {
  setStage('closing previous journal database')
  await closeAgentSessionRecordStoreDatabase()
  const [
    { openStructuredAgentSessionSqlJournalDatabase: openJournal },
    { AgentSessionRecordStore },
    { readDeletedChats }
  ] = await Promise.all([
    import('../installation/structured-agent-session-journal-open'),
    import('./agent-session-record-store'),
    import('./agent-session-record-forgets')
  ])
  const { journalDatabase, records: installed } = await openJournal({
    ...location,
    onStage: setStage,
    closeFailedOpen: closeAgentSessionRecordStoreDatabase
  })
  try {
    const { deletedChats, hasSavedChats, ...records } = installed
    setStage('reading deleted chats')
    return {
      journalDatabase,
      // Unreconciled/read-only fallback cannot establish that the journal was empty.
      hasSavedChats: hasSavedChats ?? true,
      store: AgentSessionRecordStore.open({
        journalDatabase,
        records,
        hostId: location.hostId,
        legacySessionTabIds: location.legacySessionTabIds,
        deletedChats: deletedChats ?? (await readDeletedChats(journalDatabase)),
        teammateHomeBots: location.teammateHomeBots
      })
    }
  } catch (error) {
    await closeAgentSessionRecordStoreDatabase(journalDatabase)
    throw error
  }
}

/** Retain the physical owner until its dependents drain and its database actually closes. */
export function retireAgentSessionRecordStore(
  retire: (opened: OpenedAgentSessionRecordStore | null) => Promise<void>
): Promise<void> {
  retirementGeneration++
  const slot = opening
  if (!slot) {
    return retire(null)
  }
  if (!slot.retire) {
    slot.retire = retire
    slot.database?.stopMaintenance()
    slot.store = undefined
    sessionCrewChanges.notify(new Set(['topology', 'records']))
  }
  return finishRetirement(slot)
}

function finishRetirement(slot: RecordStoreSlot): Promise<void> {
  if (!slot.retiring) {
    const retire = slot.retire!
    slot.retiring = slot.opened
      .catch(() => null)
      .then(retire)
      .then(() => {
        if (opening === slot) {
          opening = null
        }
      })
      .catch((error: unknown) => {
        slot.retiring = undefined
        throw error
      })
  }
  return slot.retiring
}

/** Whether this profile holds a structured chat: a record or tab in the journal database. */
export function hasPersistedStructuredAgentSessionStore(
  stateDirectory: string,
  // Not following a link: one whose target is missing is unreadable, not empty.
  fileExists: (path: string) => boolean = (path) =>
    lstatSync(path, { throwIfNoEntry: false }) !== undefined
): boolean {
  const currentPath = journalDomainDatabasePath(stateDirectory)
  try {
    const databasePath = fileExists(currentPath) ? currentPath : journalDatabasePath(stateDirectory)
    if (!fileExists(databasePath)) {
      return false
    }
    return journalDatabaseHoldsAgentSessions(databasePath)
  } catch {
    // A database that cannot be read cannot say it is empty.
    return true
  }
}
