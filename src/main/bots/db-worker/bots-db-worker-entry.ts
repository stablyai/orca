// The bots DB worker: the SQL for bot items and the work record runs here, off the runtime's thread. One request
// at a time (the client serializes them), each answered by one store call.
import SyncDatabase from '../../sqlite/sync-database'
import { ItemReminderStore } from '../items/bot-item-reminder-store'
import { REMINDER_OPS } from '../items/bot-item-reminder-ops'
import type { BotItemCommitted } from '#shared/bots/items/bot-item-committed'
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
import { errorMessage } from '#shared/errors/error-message'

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
  call: (
    op: string,
    args: readonly unknown[],
    scope?: BotsDbWorkerRequest['reminderScope']
  ) => { found: boolean; value?: unknown; committed?: BotItemCommitted[] }
  inodeKey?: string
  readerReady?: boolean
  takePendingWaitingAsks?: () => PendingWaitingAsk[]
  /** Runs one bounded retention batch when due; returns true when a full batch was deleted. */
  prune?: (now: number) => boolean
  shrinkMemory: () => void
  dispose: () => void
}

function openItems(path: string): OpenStore {
  const signals: BotItemCommitted[] = []
  const store = BotItemsStore.open(path, { committed: (item) => signals.push(item) })
  return {
    readerReady: store.readerReady,
    call: (op, args, scope) => {
      if (op === BOTS_DB_KEEP_WAITING_ASKS_OP) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: internal op carries PendingWaitingAsk[] produced by the WAL reader worker.
        const entries = Array.isArray(args[0]) ? (args[0] as readonly PendingWaitingAsk[]) : []
        store.keepWaitingAsks(entries)
        return { found: true, value: undefined }
      }
      if (!isBotItemsOp(op)) {
        return { found: false }
      }
      try {
        store.reminderScope = scope
        const value = callBotItemsOp(store, op, args)
        return { found: true, value, ...(signals.length ? { committed: signals.slice() } : {}) }
      } finally {
        store.reminderScope = undefined
        signals.length = 0
      }
    },
    shrinkMemory: () => store.shrinkMemory(),
    dispose: () => store.dispose()
  }
}

function openItemsReadOnly(path: string): OpenStore | null {
  const store = BotItemsStore.openReadOnly(path)
  if (!store) {
    return null
  }
  return {
    call: (op, args) =>
      isBotItemsReadOnlyOp(op)
        ? { found: true, value: callBotItemsOp(store, op, args) }
        : { found: false },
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

function openReminders(path: string): OpenStore {
  const db = new SyncDatabase(path, { fileMustExist: true, timeout: 5000 })
  try {
    const store = new ItemReminderStore(db)
    return {
      call: (op, args) => {
        const name = REMINDER_OPS.find((key) => key === op)
        if (!name) {
          return { found: false }
        }
        const method: (...args: never[]) => unknown = store[name]
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the typed reminder client submits these arguments.
        return { found: true, value: method.apply(store, args as never[]) }
      },
      shrinkMemory: () => db.pragma('shrink_memory'),
      dispose: () => db.close()
    }
  } catch (error) {
    db.close()
    throw error
  }
}

/** Each store this worker hosts, by the name requests carry. */
const STORES: Record<BotsDbStoreName, (path: string) => OpenStore> = {
  reminders: openReminders,
  items: openItems,
  work: openWork
}

const opened = new Map<string, OpenStore>()

function fileKey(path: string): string | undefined {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false })
  return stat && `${stat.dev}:${stat.ino}`
}

function storeFor(request: BotsDbWorkerRequest, readOnly: boolean): OpenStore | null {
  const { store: name, path } = request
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
  const next = readOnly ? openItemsReadOnly(path) : STORES[name](path)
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
    const result = store.call(request.op, request.args, request.reminderScope)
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
      ...(result.committed ? { committed: result.committed } : {}),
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
