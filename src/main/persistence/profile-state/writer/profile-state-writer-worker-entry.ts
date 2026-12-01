import type Database from '../../../sqlite/sync-database'
import { parentPort, workerData } from 'node:worker_threads'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'
import { writeVersionedProfileStateExport } from '../legacy-json/profile-state-versioned-export'
import {
  encodeProfileStateWriterError,
  ProfileStateWriterError
} from './profile-state-writer-errors'
import {
  isProfileStateWriterInitialization,
  isProfileStateWriterRequest,
  type AutomationRunPersistedBase,
  type ProfileStateWriterRequest,
  type ProfileStateWriterResponse
} from './profile-state-writer-protocol'
import { installWorkerSendLedger } from '../../../worker-threads/worker-send-ledger'
import {
  forgetCommittedProfileStateDomains,
  profileStateWriterPatching
} from '../documents/profile-state-patched-domains'
import { AUTOMATION_RUNS_ARRAY } from '../automation-runs/profile-state-automation-runs-model'
import {
  readAutomationRunsPersistedBase,
  rehydrateAutomationRunSnapshotFromSqlite
} from './profile-state-writer-run-rehydrate'

import {
  automationRunValues,
  parsedAutomationRuns,
  WriterAutomationRunSnapshot
} from './profile-state-writer-run-snapshot'

installWorkerSendLedger('orca-profile-state-writer')

if (!parentPort) {
  throw new Error('Profile state writer requires a worker thread')
}
const port = parentPort
const IDLE_SHRINK_MS = 30_000
const IDLE_FORGET_DOMAINS_MS = 5 * 60_000
const IDLE_RECLAIM_MIN_FREE_PAGES = 64
const IDLE_RECLAIM_PAGES = 256
const LEGACY_VACUUM_MIN_FREE_PAGES = 1024
const LEGACY_VACUUM_MAX_LIVE_BYTES = 64 * 1024 * 1024
let authority: ProfileStateSqliteAuthority | undefined
let busy = false
let stopping = false
let previousId = 0
let idleTrimTimer: ReturnType<typeof setTimeout> | undefined
let idleForgetTimer: ReturnType<typeof setTimeout> | undefined
const runSnapshot = new WriterAutomationRunSnapshot()

function clearIdleTrim(): void {
  if (idleTrimTimer !== undefined) {
    clearTimeout(idleTrimTimer)
    idleTrimTimer = undefined
  }
  if (idleForgetTimer !== undefined) {
    clearTimeout(idleForgetTimer)
    idleForgetTimer = undefined
  }
}

function scheduleIdleMemoryTrim(): void {
  idleTrimTimer = setTimeout(() => {
    idleTrimTimer = undefined
    if (busy || stopping) {
      return
    }
    const db = authority?.openDatabase
    if (db && !db.isTransaction) {
      let moreFree = false
      try {
        if (Number(db.pragma('auto_vacuum', { simple: true })) === 2) {
          const freeBefore = Number(db.pragma('freelist_count', { simple: true }))
          if (freeBefore >= IDLE_RECLAIM_MIN_FREE_PAGES) {
            db.exec(`PRAGMA incremental_vacuum(${IDLE_RECLAIM_PAGES})`)
            const freeAfter = Number(db.pragma('freelist_count', { simple: true }))
            moreFree = freeAfter >= IDLE_RECLAIM_MIN_FREE_PAGES && freeAfter < freeBefore
          }
        }
      } catch {
        // Best-effort idle freelist reclamation.
      }
      try {
        db.pragma('shrink_memory')
      } catch {
        // Best-effort idle memory release.
      }
      if (moreFree && !busy && !stopping && idleTrimTimer === undefined) {
        scheduleIdleMemoryTrim()
      }
    }
  }, IDLE_SHRINK_MS)
  idleTrimTimer.unref?.()
}

function scheduleIdleTrim(): void {
  clearIdleTrim()
  if (stopping) {
    return
  }
  scheduleIdleMemoryTrim()
  idleForgetTimer = setTimeout(() => {
    idleForgetTimer = undefined
    if (busy || stopping) {
      return
    }
    forgetCommittedProfileStateDomains()
    runSnapshot.forget()
  }, IDLE_FORGET_DOMAINS_MS)
  idleForgetTimer.unref?.()
}

function compactLegacyProfileStateOnClose(db: Database.Database | undefined): void {
  if (!db || db.isTransaction) {
    return
  }
  try {
    if (Number(db.pragma('auto_vacuum', { simple: true })) !== 0) {
      return
    }
    const freePages = Number(db.pragma('freelist_count', { simple: true }))
    if (freePages < LEGACY_VACUUM_MIN_FREE_PAGES) {
      return
    }
    const pageCount = Number(db.pragma('page_count', { simple: true }))
    const pageSize = Number(db.pragma('page_size', { simple: true }))
    if ((pageCount - freePages) * pageSize > LEGACY_VACUUM_MAX_LIVE_BYTES) {
      return
    }
    // One-time atomic conversion of legacy auto_vacuum=NONE files to INCREMENTAL on graceful close.
    db.exec('PRAGMA auto_vacuum = INCREMENTAL; VACUUM;')
  } catch {
    // Best-effort: SQLite rolls back VACUUM on failure without losing data.
  }
}

function reply(response: ProfileStateWriterResponse): void {
  port.postMessage(response)
}

function close(): void {
  stopping = true
  clearIdleTrim()
  try {
    authority?.close()
  } finally {
    port.close()
  }
}

async function execute(request: ProfileStateWriterRequest): Promise<ProfileStateWriterResponse> {
  if (!authority) {
    throw new Error('Profile state writer is not initialized')
  }
  let exportedRevision: number | null | undefined
  let automationRunsBase: AutomationRunPersistedBase | undefined
  switch (request.command) {
    case 'write-state':
      runSnapshot.forget()
      forgetCommittedProfileStateDomains()
      authority.writeSerializedState(Buffer.from(request.payload))
      break
    case 'write-complete':
      runSnapshot.forget()
      authority.writeCompleteSerializedDomains(request.replacements, {
        patches: request.patches,
        patching: profileStateWriterPatching
      })
      break
    case 'write-domains':
      if (request.replacements.some(({ domain }) => domain === 'automationRuns')) {
        runSnapshot.forget()
      }
      authority.writeSerializedDomains(request.replacements, {
        patches: request.patches,
        patching: profileStateWriterPatching
      })
      break
    case 'write-automation': {
      const currentAuthority = authority
      const history = runSnapshot.resolve(request, (persistedBase) => {
        currentAuthority.assertCurrentRevision()
        const db = currentAuthority.openDatabase
        return db
          ? rehydrateAutomationRunSnapshotFromSqlite(db, currentAuthority.revision, persistedBase)
          : undefined
      })
      const incoming = parsedAutomationRuns(history)
      // Run-row deltas and split-domain patches commit atomically in one transaction.
      authority.writeSerializedDomains(request.replacements, {
        automationRunsAfter: incoming ?? automationRunValues(history),
        patches: request.patches,
        patching: profileStateWriterPatching
      })
      runSnapshot.commit(request.runSnapshot, history)
      if (incoming?.presence === AUTOMATION_RUNS_ARRAY && authority.openDatabase) {
        automationRunsBase = readAutomationRunsPersistedBase(
          authority.openDatabase,
          authority.revision,
          incoming.runs.length
        )
      }
      break
    }
    case 'assert-revision':
      authority.assertCurrentRevision()
      break
    case 'export-json':
      authority.assertCurrentRevision()
      exportedRevision = authority.writeJsonExport(request.targetPath)
      break
    case 'export-latest':
      authority.assertCurrentRevision()
      exportedRevision =
        writeVersionedProfileStateExport(
          request.targetPath,
          authority.writeJsonExport.bind(authority)
        ) ?? null
      break
    case 'close':
      if (request.refreshLegacyDocuments) {
        compactLegacyProfileStateOnClose(authority.openDatabase)
      }
      authority.close({ refreshLegacyDocuments: request.refreshLegacyDocuments })
      stopping = true
      break
  }
  return {
    id: request.id,
    ok: true,
    revision: authority.revision,
    ...(exportedRevision === undefined ? {} : { exportedRevision }),
    ...(automationRunsBase === undefined ? {} : { automationRunsBase })
  }
}

async function accept(value: unknown): Promise<void> {
  if (stopping) {
    return
  }
  if (!isProfileStateWriterRequest(value) || busy || value.id <= previousId) {
    stopping = true
    reply({
      id: 0,
      ok: false,
      error: encodeProfileStateWriterError(
        new ProfileStateWriterError(
          'profile-state-writer-protocol',
          'Invalid profile state writer request',
          'indeterminate'
        )
      )
    })
    if (!busy) {
      close()
    }
    return
  }
  clearIdleTrim()
  busy = true
  previousId = value.id
  try {
    reply(await execute(value))
  } catch (error) {
    // Export staging accepts both JSON versions; only uncertain SQL outcomes retire the writer.
    const failure = encodeProfileStateWriterError(error, value.command === 'close')
    runSnapshot.forget()
    reply({ id: value.id, ok: false, error: failure })
    stopping ||= failure.outcome === 'indeterminate'
  } finally {
    busy = false
    if (stopping) {
      close()
    } else {
      scheduleIdleTrim()
    }
  }
}

try {
  const initialization: unknown = workerData
  if (!isProfileStateWriterInitialization(initialization)) {
    throw new ProfileStateWriterError(
      'profile-state-writer-initialization',
      'Invalid profile state writer initialization',
      'known-failure'
    )
  }
  authority = new ProfileStateSqliteAuthority(initialization.databasePath, initialization.profileId)
  authority.initializeFromRevision(initialization.revision)
  reply({ id: 0, ok: true, revision: authority.revision })
  scheduleIdleTrim()
  port.on('message', (value: unknown) => {
    void accept(value)
  })
} catch (error) {
  reply({ id: 0, ok: false, error: encodeProfileStateWriterError(error) })
  close()
}
