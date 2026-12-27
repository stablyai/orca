import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import type { AgentJournalMcpApp } from '../../../../shared/native-chat/mcp-apps/native-chat-mcp-app'
import { hasMcpAppFiles } from '../../../native-chat/mcp-apps/mcp-app-snapshot'
import {
  CodexAppServerRequestError,
  CodexAppServerUnsupportedError
} from '../../app-server/codex-app-server-request-error'
import { CodexAppServerFrameSizeError } from '../../app-server/codex-app-server-frame-size-error'

const MAX_CACHED_APPS = 256
export const MAX_QUEUED_CAPTURES = 4
export const fileChecks = new PrioritySemaphore(4)

type AppCall = { key: string; server: string; tool: string; references: number }
type QueuedCapture = {
  call: AppCall
  key: string
  load: () => Promise<AgentJournalMcpApp | null>
  repair: boolean
  superseded?: 'replace' | 'enrich'
  retry?: () => Promise<void> | undefined
  attach: (app: AgentJournalMcpApp) => void
  done: PromiseWithResolvers<void>
}

// A call owns its identity for as long as any capture or saved resource refers to it.
const calls = new Map<string, AppCall>()
const ready = new Map<string, { call: AppCall; app: AgentJournalMcpApp | null }>()

export function appCall(key: string, server: string, tool: string) {
  const call = calls.get(key) ?? { key, server, tool, references: 0 }
  return call.server === server && call.tool === tool ? call : null
}

function retain(call: AppCall) {
  calls.set(call.key, call)
  call.references++
}

function releaseCall(call: AppCall) {
  call.references--
  if (call.references === 0) {
    calls.delete(call.key)
  }
}

export function cachedDocument(key: string) {
  return ready.get(key)?.app
}

export function forgetDocument(key: string, refresh?: QueuedCapture['superseded']) {
  const job = refresh && inFlight.get(key)
  if (job) {
    job.superseded = refresh
  }
  const entry = ready.get(key)
  if (entry && (refresh !== 'enrich' || !entry.app?.hasAppData)) {
    ready.delete(key)
    releaseCall(entry.call)
  }
}

export function keep<T>(map: Map<string, T>, key: string, value: T, max: number): void {
  map.delete(key)
  map.set(key, value)
  for (const oldest of map.keys()) {
    if (map.size <= max) {
      break
    }
    map.delete(oldest)
  }
}

type FileCheck = { finish: (valid: boolean) => Promise<void> | undefined; done: Promise<void> }
const checking = new WeakMap<AgentJournalMcpApp, FileCheck>()

export async function appFilesAvailable(app: AgentJournalMcpApp) {
  const release = await fileChecks.acquire(0)
  try {
    return await hasMcpAppFiles(app)
  } finally {
    release()
  }
}

// A replay can report the same row again while a file check is waiting.
function checkCapture(app: AgentJournalMcpApp, finish: FileCheck['finish']) {
  const pending = checking.get(app)
  if (pending) {
    pending.finish = finish
    return pending.done
  }
  if (fileChecks.pendingCount >= MAX_CACHED_APPS) {
    return
  }
  const run = () => appFilesAvailable(app).finally(() => checking.delete(app))
  const check: FileCheck = {
    finish,
    done: run()
      .then((valid) => check.finish(valid))
      .catch(() => {})
  }
  checking.set(app, check)
  return check.done
}

export function recheckCachedApp(
  key: string,
  app: AgentJournalMcpApp,
  onMissing: () => Promise<void>
) {
  return checkCapture(app, (valid) => {
    if (valid) {
      return
    }
    if (cachedDocument(key) === app) {
      forgetDocument(key)
    }
    return onMissing()
  })
}

// A new connection can replay a row before its previous capture finishes.
const inFlight = new Map<string, QueuedCapture>()
const queued = new Map<string, CodexAppQueue>()

/** Coalesce pending corrections and run only one document request at once per translator. */
export class CodexAppQueue {
  private active?: string
  private waiting = new Map<string, QueuedCapture>()
  private queue?: Promise<void>

  get busy() {
    return this.queue !== undefined
  }

  cancel(row: string, keepKey?: string) {
    const owner = queued.get(row)
    const job = owner?.waiting.get(row)
    if (owner && job && (owner !== this || job.key !== keepKey)) {
      owner.waiting.delete(row)
      queued.delete(row)
      releaseCall(job.call)
      job.done.resolve()
    }
  }

  add(
    row: string,
    call: AppCall,
    key: string,
    load: QueuedCapture['load'],
    attach: QueuedCapture['attach'],
    current: () => boolean,
    repair: boolean
  ): Promise<void> | undefined {
    const runningJob = inFlight.get(key)
    const prior = runningJob ?? this.waiting.get(row)
    if (prior?.key === key) {
      if (runningJob) {
        // A reconnect must retry through the new connection's queue, even if the old one was idle.
        prior.retry = () =>
          current() ? this.add(row, call, key, load, attach, current, repair) : undefined
      } else {
        prior.load = load
      }
      prior.attach = attach
      return prior.done.promise
    }
    const active = this.active
    const running = active !== undefined && active !== row && !this.waiting.has(active)
    if (this.waiting.size + Number(running) >= MAX_QUEUED_CAPTURES) {
      return
    }
    retain(call)
    const job = { call, key, load, attach, repair, done: Promise.withResolvers<void>() }
    this.waiting.set(row, job)
    queued.set(row, this)
    this.queue ??= this.drain()
    return job.done.promise
  }

  private async drain() {
    await Promise.resolve()
    for (;;) {
      // A live Map iterator across await retains superseded jobs when waiting rows churn.
      const next = this.waiting.entries().next()
      if (next.done) {
        break
      }
      const [row, job] = next.value
      this.waiting.delete(row)
      queued.delete(row)
      // A missing-file repair can run only from idle and never reserves a fresh capture's slot.
      this.active = job.repair ? undefined : row
      inFlight.set(job.key, job)
      let retry: QueuedCapture['retry']
      try {
        const app = await job.load().catch((error) => {
          if (
            error instanceof CodexAppServerFrameSizeError ||
            error instanceof CodexAppServerUnsupportedError ||
            error instanceof CodexAppServerRequestError
          ) {
            return null
          }
          throw error
        })
        if (job.superseded === 'replace' || (job.superseded && !app?.hasAppData)) {
          retry = job.retry
          continue
        }
        // A newer correction can itself be superseded while it waits behind another row.
        forgetDocument(job.key)
        retain(job.call)
        ready.set(job.key, { call: job.call, app })
        if (ready.size > MAX_CACHED_APPS) {
          const oldest = ready.keys().next().value
          if (oldest !== undefined) {
            forgetDocument(oldest)
          }
        }
        if (app) {
          job.attach(app)
        }
      } catch {
        retry = job.retry
      } finally {
        inFlight.delete(job.key)
        job.done.resolve(retry?.())
        releaseCall(job.call)
      }
    }
    this.active = undefined
    this.queue = undefined
  }
}
