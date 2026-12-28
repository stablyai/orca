// The bots DB worker: every bot SQLite store's SQL runs here, off the runtime's thread. One request
// at a time (the client serializes them), each answered by one store call.
import { statSync } from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'
import { BotItemError } from '../items/bot-item-error'
import { callBotItemsOp, isBotItemsOp, isBotItemsReadOnlyOp } from '../items/bot-items-ops'
import { BotItemsStore } from '../items/bot-items-store'
import type { PendingWaitingAsk } from '../items/bot-item-waiting-ask-keep'
import { callBotWorkOp, isBotWorkOp } from '../work/bot-work-ops'
import {
  BOT_WORK_CLOSED_RETENTION_MS,
  BOT_WORK_PRUNE_BATCH_LIMIT,
  BotWorkStore
} from '../work/bot-work-store'
import {
  BOTS_DB_KEEP_WAITING_ASKS_OP,
  type BotsDbStoreName,
  type BotsDbWorkerRequest,
  type BotsDbWorkerResponse
} from './bots-db-worker-protocol'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import { errorMessage } from '../../../shared/errors/error-message'

installWorkerSendLedger('orca-bots-db')

const IDLE_SHRINK_MS = 30_000
export const BOT_WORK_PRUNE_DRAIN_COOLDOWN_MS = 60_000
export const BOT_WORK_PRUNE_DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000
let idleShrinkTimer: ReturnType<typeof setTimeout> | undefined

const workerReadOnly =
  typeof workerData === 'object' &&
  workerData !== null &&
  'readOnly' in workerData &&
  workerData.readOnly === true

/** A store the worker opened: runs one named call, or answers that it has no such call. */
type OpenStore = {
  inodeKey?: string
  readerReady?: boolean
  call: (op: string, args: readonly unknown[]) => { found: boolean; value?: unknown }
  setSlackIntentsEnabled?: (enabled: boolean) => void
  takePendingWaitingAsks?: () => PendingWaitingAsk[]
  /** Runs one bounded retention batch when due; returns true when a full batch was deleted. */
  prune?: (now: number) => boolean
  shrinkMemory: () => void
  dispose: () => void
}

function openItems(path: string, slackIntentsEnabled?: boolean): OpenStore {
  const store = BotItemsStore.open(path, { slackIntentsEnabled })
  return {
    readerReady: store.readerReady,
    call: (op, args) => {
      if (op === BOTS_DB_KEEP_WAITING_ASKS_OP) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: internal op carries PendingWaitingAsk[] produced by the WAL reader worker.
        const entries = Array.isArray(args[0]) ? (args[0] as readonly PendingWaitingAsk[]) : []
        store.keepWaitingAsks(entries)
        return { found: true, value: undefined }
      }
      return isBotItemsOp(op)
        ? { found: true, value: callBotItemsOp(store, op, args) }
        : { found: false }
    },
    setSlackIntentsEnabled: (enabled) => store.setSlackIntentsEnabled(enabled),
    shrinkMemory: () => store.shrinkMemory(),
    dispose: () => store.dispose()
  }
}

function openItemsReadOnly(path: string, slackIntentsEnabled?: boolean): OpenStore | null {
  const store = BotItemsStore.openReadOnly(path, { slackIntentsEnabled })
  if (!store) {
    return null
  }
  return {
    call: (op, args) =>
      isBotItemsReadOnlyOp(op)
        ? { found: true, value: callBotItemsOp(store, op, args) }
        : { found: false },
    setSlackIntentsEnabled: (enabled) => store.setSlackIntentsEnabled(enabled),
    takePendingWaitingAsks: () => store.takePendingWaitingAsks(),
    shrinkMemory: () => store.shrinkMemory(),
    dispose: () => store.dispose()
  }
}

function openWork(path: string): OpenStore {
  const store = BotWorkStore.open(path)
  let nextPruneAt = 0
  return {
    call: (op, args) =>
      isBotWorkOp(op) ? { found: true, value: callBotWorkOp(store, op, args) } : { found: false },
    prune: (now) => {
      if (now < nextPruneAt) {
        return false
      }
      // Advance before running so a throwing prune (busy/read-only DB) backs off instead of retrying every request.
      nextPruneAt = now + BOT_WORK_PRUNE_DRAIN_COOLDOWN_MS
      const deleted = store.pruneClosed(
        now,
        BOT_WORK_CLOSED_RETENTION_MS,
        BOT_WORK_PRUNE_BATCH_LIMIT
      )
      if (deleted < BOT_WORK_PRUNE_BATCH_LIMIT) {
        nextPruneAt = now + BOT_WORK_PRUNE_DAILY_COOLDOWN_MS
        return false
      }
      return true
    },
    shrinkMemory: () => store.shrinkMemory(),
    dispose: () => store.dispose()
  }
}

/** Each store this worker hosts, by the name requests carry. */
const STORES: Record<BotsDbStoreName, (path: string, slackIntentsEnabled?: boolean) => OpenStore> =
  {
    items: openItems,
    work: openWork
  }

const opened = new Map<string, OpenStore>()

function fileKey(path: string): string | undefined {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false })
  return stat && `${stat.dev}:${stat.ino}`
}

function storeFor(request: BotsDbWorkerRequest, readOnly: boolean): OpenStore | null {
  const { store: name, path, slackIntentsEnabled } = request
  const key = `${readOnly ? 'ro' : 'rw'}\0${name}\0${path}`
  const file = name === 'items' && path !== ':memory:'
  const inodeKey = file ? fileKey(path) : undefined
  const store = opened.get(key)
  if (store && store.inodeKey !== inodeKey) {
    dropOpenedStore(key)
  }
  if (
    (readOnly || request.op === BOTS_DB_KEEP_WAITING_ASKS_OP) &&
    (!inodeKey || inodeKey !== request.inodeKey)
  ) {
    return null
  }
  if (store && store.inodeKey === inodeKey) {
    return store
  }
  const next = readOnly
    ? openItemsReadOnly(path, slackIntentsEnabled)
    : STORES[name](path, slackIntentsEnabled)
  if (!next) {
    return null
  }
  if (file) {
    try {
      next.inodeKey = fileKey(path)
      if (!next.inodeKey || (inodeKey && next.inodeKey !== inodeKey)) {
        throw new Error('Items file changed while opening')
      }
    } catch (error) {
      next.dispose()
      throw error
    }
  }
  opened.set(key, next)
  return next
}

function dropOpenedStore(key: string): void {
  const store = opened.get(key)
  if (!store) {
    return
  }
  opened.delete(key)
  try {
    store.dispose()
  } catch {
    // Ignore close errors while retiring a broken handle.
  }
}

/** Exported for tests, which run it in process behind the same async boundary. */
export function handleBotsDbRequest(
  request: BotsDbWorkerRequest,
  now = Date.now(),
  options?: { readOnly?: boolean }
): BotsDbWorkerResponse {
  if (options?.readOnly) {
    if (request.store !== 'items' || !isBotItemsReadOnlyOp(request.op)) {
      return { id: request.id, ok: false, fallbackToWriter: true }
    }
    const key = `ro\0items\0${request.path}`
    let store: OpenStore | null = null
    try {
      store = storeFor(request, true)
      if (!store) {
        return { id: request.id, ok: false, fallbackToWriter: true }
      }
      if (typeof request.slackIntentsEnabled === 'boolean') {
        store.setSlackIntentsEnabled?.(request.slackIntentsEnabled)
      }
      const result = store.call(request.op, request.args)
      if (!result.found) {
        return { id: request.id, ok: false, fallbackToWriter: true }
      }
      const pending = store.takePendingWaitingAsks?.() ?? []
      return {
        id: request.id,
        ok: true,
        value: result.value,
        ...(pending.length > 0 ? { pendingWaitingAsks: pending } : {})
      }
    } catch (error) {
      store?.takePendingWaitingAsks?.()
      if (error instanceof BotItemError) {
        return {
          id: request.id,
          ok: false,
          error: error.message,
          code: error.code,
          data: error.data
        }
      }
      // Drop the read-only handle on unexpected SQLite errors so the next read re-probes cleanly.
      dropOpenedStore(key)
      return { id: request.id, ok: false, error: errorMessage(error) }
    }
  }
  try {
    if (!Object.hasOwn(STORES, request.store)) {
      throw new Error(`The bots DB worker has no ${request.store} store.`)
    }
    const store = storeFor(request, false)
    if (!store) {
      return { id: request.id, ok: true, value: undefined }
    }
    if (request.store === 'items' && typeof request.slackIntentsEnabled === 'boolean') {
      store.setSlackIntentsEnabled?.(request.slackIntentsEnabled)
    }
    const result = store.call(request.op, request.args)
    if (!result.found) {
      throw new Error(`The bots DB worker has no ${request.store}.${request.op}.`)
    }
    if (request.op !== 'pruneClosed' && request.op !== BOTS_DB_KEEP_WAITING_ASKS_OP) {
      try {
        store.prune?.(now)
      } catch {
        // Best-effort retention pruning; retry when next due.
      }
    }
    return {
      id: request.id,
      ok: true,
      value: result.value,
      ...(store.readerReady && store.inodeKey ? { inodeKey: store.inodeKey } : {})
    }
  } catch (error) {
    if (error instanceof BotItemError) {
      return { id: request.id, ok: false, error: error.message, code: error.code, data: error.data }
    }
    return {
      id: request.id,
      ok: false,
      error: errorMessage(error)
    }
  }
}

function clearIdleShrink(): void {
  if (idleShrinkTimer !== undefined) {
    clearTimeout(idleShrinkTimer)
    idleShrinkTimer = undefined
  }
}

function scheduleIdleShrink(): void {
  clearIdleShrink()
  idleShrinkTimer = setTimeout(() => {
    idleShrinkTimer = undefined
    const now = Date.now()
    for (const store of opened.values()) {
      try {
        store.prune?.(now)
      } catch {
        // Best-effort retention pruning; retry when next due.
      }
      store.shrinkMemory()
    }
  }, IDLE_SHRINK_MS)
  idleShrinkTimer.unref?.()
}

/** Closes every open file; the next request reopens. */
export function closeBotsDbStores(): void {
  clearIdleShrink()
  for (const store of opened.values()) {
    store.dispose()
  }
  opened.clear()
}

const port = parentPort
if (port) {
  port.on('message', (request: BotsDbWorkerRequest) => {
    clearIdleShrink()
    port.postMessage(handleBotsDbRequest(request, Date.now(), { readOnly: workerReadOnly }))
    scheduleIdleShrink()
  })
  port.on('close', closeBotsDbStores)
}
