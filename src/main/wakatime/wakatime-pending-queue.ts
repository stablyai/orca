import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { WakaTimeActivityEvent } from '../../shared/wakatime/wakatime-types'
import {
  computeWakaTimeLaunchRetryDelayMs,
  type HeartbeatBatchOutcome
} from './wakatime-cli-runner'
import { getWakaTimeResourcesDir } from './wakatime-config-file'
import type { WakaTimeHeartbeatBuffer } from './wakatime-heartbeat-buffer'

const MAX_PERSISTED_HEARTBEATS = 200
let pendingWriteChain: Promise<void> = Promise.resolve()

function getPendingQueuePath(): string {
  return join(getWakaTimeResourcesDir(), 'orca-pending-heartbeats.json')
}

function isPersistedEvent(value: unknown): value is WakaTimeActivityEvent {
  if (!value || typeof value !== 'object') {
    return false
  }
  return (
    'entity' in value &&
    typeof value.entity === 'string' &&
    'entityType' in value &&
    typeof value.entityType === 'string' &&
    'category' in value &&
    typeof value.category === 'string' &&
    'source' in value &&
    typeof value.source === 'string'
  )
}

/** Reads persisted pending heartbeats without deleting the file until the CLI accepts them. */
export async function readPendingWakaTimeHeartbeats(): Promise<{
  events: WakaTimeActivityEvent[]
  restored: boolean
}> {
  const filePath = getPendingQueuePath()
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return {
      events: Array.isArray(parsed) ? parsed.filter(isPersistedEvent) : [],
      restored: true
    }
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined
    return { events: [], restored: code === 'ENOENT' }
  }
}

export async function restorePendingWakaTimeIntoBuffer(
  buffer: WakaTimeHeartbeatBuffer
): Promise<boolean> {
  const result = await readPendingWakaTimeHeartbeats()
  if (result.events.length > 0) {
    buffer.requeueFront(result.events)
  }
  return result.restored
}

export async function persistPendingWakaTimeOnDispose(options: {
  buffer: WakaTimeHeartbeatBuffer
  pendingRestorePromise: Promise<void> | null
  isPendingRestored: () => boolean
  getActiveFlushPromise: () => Promise<void> | null
  flush: () => Promise<void>
}): Promise<void> {
  await options.pendingRestorePromise?.catch(() => {})
  const checkpoint = async (): Promise<void> => {
    await writePendingWakaTimeHeartbeats(options.buffer.peekAll()).catch(() => {})
  }
  if (options.buffer.queuedCount > 0) {
    await checkpoint()
  }
  await options.getActiveFlushPromise()?.catch(() => {})
  await options.flush()
  if (options.isPendingRestored() || options.buffer.queuedCount > 0) {
    await checkpoint()
  }
}

/** Atomically replaces the pending queue file, or removes it when empty, serialized to prevent out-of-order overwrites. */
export function writePendingWakaTimeHeartbeats(
  events: readonly WakaTimeActivityEvent[]
): Promise<void> {
  const snapshot = events.slice(-MAX_PERSISTED_HEARTBEATS)
  const run = async (): Promise<void> => {
    const filePath = getPendingQueuePath()
    if (snapshot.length === 0) {
      await rm(filePath, { force: true })
      return
    }
    const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
    await mkdir(dirname(filePath), { recursive: true })
    try {
      await writeFile(tempPath, JSON.stringify(snapshot), 'utf8')
      await rename(tempPath, filePath)
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => {})
      throw error
    }
  }
  const next = pendingWriteChain.then(run, run)
  pendingWriteChain = next.catch(() => {})
  return next
}

export function reconcileWakaTimeBatchOutcome(input: {
  batch: readonly WakaTimeActivityEvent[]
  outcome: HeartbeatBatchOutcome
  buffer: WakaTimeHeartbeatBuffer
  debugLogging: boolean
  flushIntervalSeconds: number
  consecutiveLaunchFailures: number
}): { consecutiveLaunchFailures: number; retryDelayMs: number | null; accepted: boolean } {
  const { batch, outcome, buffer } = input
  const primary = batch[0]
  buffer.recordCliCall(outcome.cliCall)
  buffer.recordEvent(
    outcome.pipelineStage,
    primary.source,
    primary.entity,
    input.debugLogging,
    primary.category,
    outcome.lastError ?? undefined
  )
  if (outcome.sentCount > 0 || outcome.pipelineStage === 'send_offline') {
    void writePendingWakaTimeHeartbeats(buffer.peekAll()).catch(() => {})
    return { consecutiveLaunchFailures: 0, retryDelayMs: null, accepted: true }
  }
  if (outcome.cliCall.exitCode === null) {
    buffer.requeueFront(batch)
    const nextFailures = input.consecutiveLaunchFailures + 1
    return {
      consecutiveLaunchFailures: nextFailures,
      retryDelayMs: computeWakaTimeLaunchRetryDelayMs(input.flushIntervalSeconds, nextFailures),
      accepted: false
    }
  }
  return {
    consecutiveLaunchFailures: input.consecutiveLaunchFailures,
    retryDelayMs: null,
    accepted: false
  }
}
