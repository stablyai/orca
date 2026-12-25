import { availableLocalStorage } from '../../available-local-storage'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/chat-pane-address'
import {
  validRecord,
  parseStructuredLaunchSurfaceAddress,
  type StructuredAgentLaunchPersistedRecord
} from './structured-agent-session-launch-record'

import { parseStructuredLaunchSeedOptions } from '../../../../../shared/native-chat/input/session-options/structured-launch-seed-options'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

const LAUNCH_STORAGE_KEY = 'orca:structuredAgentLaunches:v1'
const TOMBSTONE_STORAGE_KEY = 'orca:structuredAgentLaunchCancelledSessions:v1'
const records = new Map<string, StructuredAgentLaunchPersistedRecord>()
const tombstones = new Map<string, ExecutionHostId>()
/** When each paired-host tombstone was written, so one whose host never answers again expires. */
const remoteTombstoneCancelledAt = new Map<string, number>()
const REMOTE_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000
let loaded = false
let launchSlotSignatures: ReadonlyMap<string, string> | undefined

function load(): void {
  if (loaded) {
    return
  }
  loaded = true
  const storage = availableLocalStorage()
  if (!storage) {
    return
  }
  try {
    const stored = JSON.parse(storage.getItem(LAUNCH_STORAGE_KEY) ?? '[]')
    if (Array.isArray(stored)) {
      for (const value of stored) {
        if (validRecord(value)) {
          const seedOptions = parseStructuredLaunchSeedOptions(
            'seedOptions' in value ? value.seedOptions : undefined
          )
          const surfaceAddress = parseStructuredLaunchSurfaceAddress(
            'surfaceAddress' in value ? value.surfaceAddress : undefined
          )
          const { seedOptions: _stored, surfaceAddress: _address, ...rest } = value
          records.set(value.sessionId, {
            ...rest,
            ...(surfaceAddress ? { surfaceAddress } : {}),
            ...(seedOptions ? { seedOptions } : {}),
            executionHostId:
              parseExecutionHostId(value.executionHostId)?.id ?? LOCAL_EXECUTION_HOST_ID,
            // A renderer reload cannot prove a pending request was delivered.
            lifecycle: value.lifecycle === 'pending' ? 'visibility-unknown' : value.lifecycle
          })
        }
      }
    }
    const storedTombstones = JSON.parse(storage.getItem(TOMBSTONE_STORAGE_KEY) ?? '[]')
    if (Array.isArray(storedTombstones)) {
      for (const value of storedTombstones) {
        loadTombstone(value)
      }
    }
  } catch {
    console.warn('[structured-agent-launch] could not read persisted launch state')
  }
}

function validSessionId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
}

/** A bare id is a local chat's tombstone, the only kind older builds wrote and still read. */
function loadTombstone(value: unknown): void {
  if (validSessionId(value)) {
    tombstones.set(value, LOCAL_EXECUTION_HOST_ID)
    return
  }
  if (!value || typeof value !== 'object') {
    return
  }
  const sessionId = 'sessionId' in value ? value.sessionId : undefined
  const host = parseExecutionHostId(
    'executionHostId' in value && typeof value.executionHostId === 'string'
      ? value.executionHostId
      : null
  )
  const cancelledAt = 'cancelledAt' in value ? value.cancelledAt : undefined
  if (
    !validSessionId(sessionId) ||
    !host ||
    typeof cancelledAt !== 'number' ||
    Date.now() - cancelledAt > REMOTE_TOMBSTONE_TTL_MS
  ) {
    return
  }
  tombstones.set(sessionId, host.id)
  remoteTombstoneCancelledAt.set(sessionId, cancelledAt)
}

function serializeTombstone(sessionId: string, executionHostId: ExecutionHostId): unknown {
  return executionHostId === LOCAL_EXECUTION_HOST_ID
    ? sessionId
    : {
        sessionId,
        executionHostId,
        cancelledAt: remoteTombstoneCancelledAt.get(sessionId) ?? Date.now()
      }
}

function writeRecords(): void {
  launchSlotSignatures = undefined
  const storage = availableLocalStorage()
  if (!storage) {
    return
  }
  try {
    if (records.size === 0) {
      storage.removeItem(LAUNCH_STORAGE_KEY)
    } else {
      storage.setItem(LAUNCH_STORAGE_KEY, JSON.stringify([...records.values()]))
    }
  } catch {
    // Recovery bookkeeping must never prevent launch.
    console.warn('[structured-agent-launch] could not persist launch state')
  }
}

function writeTombstones(): void {
  const storage = availableLocalStorage()
  if (!storage) {
    return
  }
  try {
    if (tombstones.size === 0) {
      storage.removeItem(TOMBSTONE_STORAGE_KEY)
    } else {
      storage.setItem(
        TOMBSTONE_STORAGE_KEY,
        JSON.stringify(
          [...tombstones].map(([sessionId, executionHostId]) =>
            serializeTombstone(sessionId, executionHostId)
          )
        )
      )
    }
  } catch {
    // Recovery bookkeeping must never prevent close.
    console.warn('[structured-agent-launch] could not persist cancellation tombstones')
  }
}

export function readStructuredAgentLaunchRecords(): readonly StructuredAgentLaunchPersistedRecord[] {
  load()
  return [...records.values()]
}

/** Each worktree's live local launch slots (target group and tab) as one comparable string, read in
 *  one pass, so a cached tab session can tell whether a worktree's slots changed. */
export function structuredLaunchSlotSignatures(): ReadonlyMap<string, string> {
  if (launchSlotSignatures) {
    return launchSlotSignatures
  }
  const slotsByWorktree = new Map<string, string[]>()
  for (const record of readStructuredAgentLaunchRecords()) {
    const worktreeId = record.surfaceAddress?.worktreeId
    if (record.executionHostId !== 'local' || record.lifecycle === 'failed' || !worktreeId) {
      continue
    }
    const slots = slotsByWorktree.get(worktreeId) ?? []
    slots.push(
      `${record.surfaceAddress?.targetGroupId ?? ''}\u0000${record.tabId ?? structuredAgentSessionTabId(record.sessionId)}`
    )
    slotsByWorktree.set(worktreeId, slots)
  }
  launchSlotSignatures = new Map(
    [...slotsByWorktree].map(([worktreeId, slots]) => [worktreeId, slots.sort().join('\u0001')])
  )
  return launchSlotSignatures
}

export function structuredLaunchSlotIds(worktreeId: string, groupId?: string): Set<string> {
  return new Set(
    readStructuredAgentLaunchRecords().flatMap((record) =>
      record.executionHostId === 'local' &&
      record.lifecycle !== 'failed' &&
      record.surfaceAddress?.worktreeId === worktreeId &&
      (!groupId || record.surfaceAddress.targetGroupId === groupId)
        ? [record.tabId ?? structuredAgentSessionTabId(record.sessionId)]
        : []
    )
  )
}

export function readStructuredAgentLaunchRecord(
  sessionId: string
): StructuredAgentLaunchPersistedRecord | undefined {
  load()
  return records.get(sessionId)
}

export function writeStructuredAgentLaunchRecord(
  record: StructuredAgentLaunchPersistedRecord
): void {
  load()
  records.set(record.sessionId, record)
  writeRecords()
}

export function updateStructuredAgentLaunchRecords(
  changes: Iterable<readonly [string, StructuredAgentLaunchPersistedRecord | null]>
): void {
  load()
  let changed = false
  for (const [sessionId, record] of changes) {
    if (record) {
      records.set(sessionId, record)
      changed = true
    } else if (records.delete(sessionId)) {
      changed = true
    }
  }
  if (changed) {
    writeRecords()
  }
}

export function deleteStructuredAgentLaunchRecord(sessionId: string): void {
  load()
  if (records.delete(sessionId)) {
    writeRecords()
  }
}

export function markStructuredAgentLaunchCancelledPersisted(
  sessionId: string,
  executionHostId: ExecutionHostId
): void {
  load()
  records.delete(sessionId)
  if (!tombstones.has(sessionId)) {
    tombstones.set(sessionId, executionHostId)
    if (executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      remoteTombstoneCancelledAt.set(sessionId, Date.now())
    }
  }
  writeRecords()
  writeTombstones()
}

export function hasStructuredAgentLaunchCancellationTombstonePersisted(sessionId: string): boolean {
  load()
  return tombstones.has(sessionId)
}

/** The cancelled sessions a host owns: only its inventory can prove one gone. */
export function readStructuredAgentLaunchCancellationTombstoneSessionIds(
  executionHostId?: ExecutionHostId
): readonly string[] {
  load()
  return [...tombstones]
    .filter(([, owner]) => executionHostId === undefined || owner === executionHostId)
    .map(([sessionId]) => sessionId)
}

export function retireStructuredAgentLaunchCancellationTombstonePersisted(
  sessionId: string
): boolean {
  load()
  const removed = tombstones.delete(sessionId)
  remoteTombstoneCancelledAt.delete(sessionId)
  if (removed) {
    writeTombstones()
  }
  return removed
}

/** Retires `executionHostId`'s tombstones its inventory no longer lists; other hosts' stay. */
export function retireAbsentStructuredAgentLaunchCancellationTombstonesPersisted(
  publishedSessionIds: ReadonlySet<string>,
  executionHostId: ExecutionHostId
): string[] {
  load()
  const retired: string[] = []
  for (const [sessionId, owner] of tombstones) {
    if (owner === executionHostId && !publishedSessionIds.has(sessionId)) {
      tombstones.delete(sessionId)
      remoteTombstoneCancelledAt.delete(sessionId)
      retired.push(sessionId)
    }
  }
  if (retired.length) {
    writeTombstones()
  }
  return retired
}

export function resetStructuredAgentLaunchPersistenceForTests(): void {
  launchSlotSignatures = undefined
  records.clear()
  tombstones.clear()
  remoteTombstoneCancelledAt.clear()
  loaded = false
}
