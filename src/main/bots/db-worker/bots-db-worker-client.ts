// The runtime's one bots DB worker: started on first use, released when idle. A crash fails the calls
// it caught (items' with items_unavailable); the next call starts a new worker. Bot stores reach their SQL only through it.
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
import { BOT_ITEM_ERROR_CODES, type BotItemErrorCode } from '../../../shared/bots/items/bot-items'
import { errorMessage } from '../../../shared/errors/error-message'
import { BotItemError } from '../items/bot-item-error'
import { BOT_ITEMS_OPS, type BotItemsCallWrap, type BotItemsRemote } from '../items/bot-items-ops'
import { BOT_WORK_OPS, type BotWorkRemote } from '../work/bot-work-ops'
import type {
  BotsDbStoreName,
  BotsDbWorkerRequest,
  BotsDbWorkerResponse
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
  private readSlackIntentsEnabled?: () => boolean

  recoverReminders?: () => void
  prepareItemWrite?: (path: string) => ItemWrite | undefined
  onItemsCommitted?: (path: string, item: BotItemCommitted, write: ItemWrite) => void

  constructor(
    factory: WorkerThreadFactory = spawnBotsDbWorker,
    private readonly timeoutMs = OPERATION_TIMEOUT_MS,
    readSlackIntentsEnabled?: () => boolean
  ) {
    this.readSlackIntentsEnabled = readSlackIntentsEnabled
    this.queue = new WorkerThreadRequestQueue({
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

  /** Binds the live host toggle reader carried on every items request (survives worker restarts). */
  setSlackIntentsEnabledReader(read: () => boolean): void {
    this.readSlackIntentsEnabled = read
  }

  /** One store call in the worker; a store's refusal comes back as the same error. */
  async call(store: BotsDbStoreName, path: string, op: string, args: unknown[]): Promise<unknown> {
    const slackIntentsEnabled = store === 'items' ? this.readSlackIntentsEnabled?.() : undefined
    let write: ItemWrite | undefined
    let response: BotsDbWorkerResponse
    try {
      write =
        store === 'items' && ['add', 'set', 'close', 'ownerStatus', 'ownerComment'].includes(op)
          ? this.prepareItemWrite?.(path)
          : undefined
      const reminderScope = write?.native
      response = await this.queue.dispatch(
        (id) => ({
          id,
          store,
          path,
          op,
          args,
          ...(reminderScope?.threads.size ? { reminderScope } : {}),
          ...(typeof slackIntentsEnabled === 'boolean' ? { slackIntentsEnabled } : {})
        }),
        this.timeoutMs
      )
    } catch (error) {
      if (write?.native?.threads.size) {
        this.recoverReminders?.()
      }
      const message = errorMessage(error)
      if (store !== 'items') {
        // Items' retry advice names an items write; any other store's failure says only what failed.
        throw new Error(`The bots DB worker didn't answer ${store}.${op}: ${message}`)
      }
      throw error instanceof BotItemError ? error : unavailable(message)
    }
    if (response.ok) {
      for (const item of response.committed ?? []) {
        try {
          if (write) {
            this.onItemsCommitted?.(path, item, write)
          }
        } catch {
          console.warn('[bots] Could not publish committed item event')
        }
      }
      return response.value
    }
    if (store === 'items' && isItemErrorCode(response.code)) {
      throw new BotItemError(response.code, response.error, response.data)
    }
    throw new Error(response.error)
  }

  /** The items store in `path`, every call answered by the worker. */
  reminders(path: string): ReminderRemote {
    const remote = Object.fromEntries(
      REMINDER_OPS.map((op) => [op, (...args: unknown[]) => this.call('reminders', path, op, args)])
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each operation forwards its arguments to the matching store method.
    return remote as unknown as ReminderRemote
  }

  items(path: string, around: BotItemsCallWrap = (_op, run) => run()): BotItemsRemote {
    const remote = Object.fromEntries(
      BOT_ITEMS_OPS.map((op) => [
        op,
        (...args: unknown[]) => around(op, () => this.call('items', path, op, args), args)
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
    this.queue.dispose()
  }
}
