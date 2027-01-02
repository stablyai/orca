// One serialized writer and an optional display reader per runtime, each released when idle.
import { REMINDER_OPS, type ReminderRemote } from '../items/bot-item-reminder-ops'
import type { BotItemCommitted } from '#shared/bots/items/bot-item-committed'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import { WorkerThreadRequestQueue } from '../../worker-threads/worker-thread-request-queue'
import type {
  WorkerRequestTransport,
  WorkerThreadFactory
} from '../../worker-threads/worker-thread-transport'
import { BOT_ITEM_ERROR_CODES, type BotItemErrorCode } from '#shared/bots/items/bot-items'
import { errorMessage } from '#shared/errors/error-message'
import { BotItemError } from '../items/bot-item-error'
import {
  BOT_ITEMS_OPS,
  isBotItemsReadOnlyOp,
  isBotItemsWriteOp,
  type BotItemsCallWrap,
  type BotItemsRemote
} from '../items/bot-items-ops'
import type { PendingWaitingAsk } from '../items/bot-item-waiting-ask-keep'
import { BOT_WORK_OPS, type BotWorkRemote } from '../work/bot-work-ops'
import {
  BOTS_DB_KEEP_WAITING_ASKS_OP,
  type BotsDbStoreName,
  type BotsDbWorkerRequest,
  type BotsDbWorkerResponse
} from './bots-db-worker-protocol'

const WORKER_ENTRY_FILENAME = 'bots-db-worker-entry.js'
// One call's budget from dispatch: a cold open (migration, WAL) plus a lock wait.
const OPERATION_TIMEOUT_MS = 10_000
const IDLE_TEARDOWN_MS = 60_000
const MAX_QUEUED_CALLS = 500

function spawnBotsDbWorker(): WorkerRequestTransport {
  return spawnWorkerThread(
    resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_ENTRY_FILENAME),
    { name: 'orca-bots-db' }
  )
}

function spawnBotsDbReadOnlyWorker(): WorkerRequestTransport {
  return spawnWorkerThread(
    resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_ENTRY_FILENAME),
    { name: 'orca-bots-db', workerData: { readOnly: true } }
  )
}

function createBotsDbQueue(
  factory: WorkerThreadFactory
): WorkerThreadRequestQueue<BotsDbWorkerRequest, BotsDbWorkerResponse> {
  return new WorkerThreadRequestQueue({
    name: 'orca-bots-db',
    factory,
    idleTeardownMs: IDLE_TEARDOWN_MS,
    maxConsecutiveDeaths: 2,
    queueCap: {
      maxQueuedCalls: MAX_QUEUED_CALLS,
      describeFull: (request) => `too many waiting calls, ${request.store}.${request.op} refused`
    },
    // A timed-out transaction can still be inside SQLite; never start a second worker beside it.
    awaitRetirement: true,
    // Plain here: call() gives items' failures their retry advice, and no other store's.
    createUnavailableError: (message) => new Error(message),
    describeTimeout: (ms) => `the bots DB worker timed out after ${ms}ms`,
    describeExit: (code) => `the bots DB worker exited with code ${code}`,
    describeCrashLoop: (lastError) => `the bots DB worker crashed repeatedly: ${lastError}`,
    onUnavailable: (error) => console.warn('[bots] bots DB worker unavailable:', error)
  })
}

function unavailable(message: string): BotItemError {
  return new BotItemError(
    'items_unavailable',
    `Items didn't answer (${message}). A write may still have landed: repeat it with the same --retry-request.`
  )
}

function isItemErrorCode(code: string | undefined): code is BotItemErrorCode {
  return code === 'invalid_argument' || BOT_ITEM_ERROR_CODES.some((entry) => entry === code)
}

type ItemWrite = {
  native: BotsDbWorkerRequest['reminderScope']
  pluginBots: ReadonlySet<string>
  dispatchedAt: number
}

export class BotsDbWorkerClient {
  private readonly queue: WorkerThreadRequestQueue<BotsDbWorkerRequest, BotsDbWorkerResponse>
  private readonly readQueue: WorkerThreadRequestQueue<
    BotsDbWorkerRequest,
    BotsDbWorkerResponse
  > | null
  private writerWriteInFlight = 0
  private readerReady = false
  private readonly writerOpenedInodes = new Map<string, string>()

  recoverReminders?: () => void
  prepareItemWrite?: (path: string) => ItemWrite | undefined
  onItemsCommitted?: (path: string, item: BotItemCommitted, write: ItemWrite) => void

  constructor(
    factory: WorkerThreadFactory = spawnBotsDbWorker,
    private readonly timeoutMs = OPERATION_TIMEOUT_MS,
    readFactory: WorkerThreadFactory | null | undefined = factory === spawnBotsDbWorker
      ? spawnBotsDbReadOnlyWorker
      : null
  ) {
    this.queue = createBotsDbQueue(factory)
    this.readQueue = readFactory ? createBotsDbQueue(readFactory) : null
  }

  private itemWriteFor(store: BotsDbStoreName, path: string, op: string): ItemWrite | undefined {
    return store === 'items' && ['add', 'set', 'close', 'ownerStatus', 'ownerComment'].includes(op)
      ? this.prepareItemWrite?.(path)
      : undefined
  }

  private publishItems(path: string, write?: ItemWrite, committed?: BotItemCommitted[]): void {
    if (!write || !committed) {
      return
    }
    for (const item of committed) {
      try {
        this.onItemsCommitted?.(path, item, write)
      } catch {
        console.warn('[bots] Could not publish committed item event')
      }
    }
  }

  /** One store call in the worker; a store's refusal comes back as the same error. */
  async call(
    store: BotsDbStoreName,
    path: string,
    op: string,
    args: unknown[],
    signal?: AbortSignal
  ): Promise<unknown> {
    let write: ItemWrite | undefined
    const buildRequest = (id: number): BotsDbWorkerRequest => ({
      id,
      store,
      path,
      op,
      args,
      ...(write?.native?.threads.size ? { reminderScope: write.native } : {})
    })
    const display = store === 'items' && isBotItemsReadOnlyOp(op)
    const writerWrite = store !== 'items' || isBotItemsWriteOp(op)
    const inodeKey = display ? this.writerOpenedInodes.get(path) : undefined
    if (!this.readQueue?.isWarm) {
      this.readerReady = false
    }
    if (writerWrite) {
      this.writerWriteInFlight++
    }
    let response: BotsDbWorkerResponse | undefined
    try {
      write = this.itemWriteFor(store, path, op)
      if (
        this.readQueue &&
        inodeKey &&
        (this.writerWriteInFlight > 0 || this.queue.isRetiring || this.readerReady)
      ) {
        try {
          const read = await this.readQueue.dispatch(
            (id) => ({ ...buildRequest(id), inodeKey }),
            this.timeoutMs,
            signal,
            undefined,
            true
          )
          this.readerReady = this.readQueue.isWarm
          if (
            this.writerOpenedInodes.get(path) === inodeKey &&
            (read.ok || (!read.fallbackToWriter && read.code))
          ) {
            response = read
          }
        } catch (error) {
          if (signal?.aborted) {
            throw error
          }
          this.readerReady = false
          // A failed reader is optional. Retry once in write order.
        }
      }
      if (!response) {
        response = await this.queue.dispatch(buildRequest, this.timeoutMs, signal, undefined, true)
        if (store === 'items' && response.ok) {
          if (response.inodeKey) {
            this.writerOpenedInodes.set(path, response.inodeKey)
          } else {
            this.writerOpenedInodes.delete(path)
          }
        }
      }
    } catch (error) {
      if (write?.native?.threads.size) {
        this.recoverReminders?.()
      }
      if (signal?.aborted) {
        throw error
      }
      const message = errorMessage(error)
      if (store !== 'items') {
        // Items' retry advice names an items write; any other store's failure says only what failed.
        throw new Error(`The bots DB worker didn't answer ${store}.${op}: ${message}`)
      }
      throw error instanceof BotItemError ? error : unavailable(message)
    } finally {
      if (writerWrite) {
        this.writerWriteInFlight--
      }
    }
    if (response.ok) {
      this.publishItems(path, write, response.committed)
      if (response.pendingWaitingAsks?.length && !this.queue.isBusy) {
        this.scheduleKeepWaitingAsks(path, inodeKey, response.pendingWaitingAsks)
      }
      return response.value
    }
    if (response.fallbackToWriter) {
      throw unavailable('items read fallback exhausted')
    }
    if (store === 'items' && isItemErrorCode(response.code)) {
      throw new BotItemError(response.code, response.error, response.data)
    }
    throw new Error(response.error)
  }

  private scheduleKeepWaitingAsks(
    path: string,
    inodeKey: string | undefined,
    pending: readonly PendingWaitingAsk[]
  ): void {
    this.writerWriteInFlight++
    void this.queue
      .dispatch(
        (id) => ({
          id,
          store: 'items',
          path,
          inodeKey,
          op: BOTS_DB_KEEP_WAITING_ASKS_OP,
          args: [pending]
        }),
        this.timeoutMs
      )
      .catch(() => {})
      .finally(() => {
        this.writerWriteInFlight--
      })
  }

  reminders(path: string): ReminderRemote {
    const remote = Object.fromEntries(
      REMINDER_OPS.map((op) => [op, (...args: unknown[]) => this.call('reminders', path, op, args)])
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each operation forwards its arguments to the matching store method.
    return remote as unknown as ReminderRemote
  }

  /** The items store in `path`, every call answered by the worker. */
  items(path: string, around: BotItemsCallWrap = (_op, run) => run()): BotItemsRemote {
    const remote = Object.fromEntries(
      BOT_ITEMS_OPS.map((op) => [
        op,
        (...args: unknown[]) => {
          const signal =
            op === 'ownerShowRows' && args[1] instanceof AbortSignal ? args[1] : undefined
          const opArgs = op === 'ownerShowRows' ? args.slice(0, 1) : args
          return around(op, () => this.call('items', path, op, opArgs, signal), opArgs)
        }
      ])
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each op forwards its own arguments to the store method of that name, whose return value the worker answers unchanged.
    return remote as unknown as BotItemsRemote
  }

  /** The work store in `path`, every call answered by the worker. */
  work(path: string): BotWorkRemote {
    const remote = Object.fromEntries(
      BOT_WORK_OPS.map((op) => [op, (...args: unknown[]) => this.call('work', path, op, args)])
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each op forwards its own arguments to the store method of that name, whose return value the worker answers unchanged.
    return remote as unknown as BotWorkRemote
  }

  dispose(): void {
    this.readerReady = false
    this.readQueue?.dispose()
    this.queue.dispose()
  }
}
