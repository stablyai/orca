import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, type UtilityProcess } from 'electron'
import {
  BACKGROUND_WORKER_IS_PAUSED_CHANNEL,
  BACKGROUND_WORKER_PAUSED_CHANNEL,
  BACKGROUND_WORKER_RESUMED_CHANNEL,
  BACKGROUND_WORKER_RETRY_CHANNEL
} from '#shared/background-worker/background-worker-pause-channels'
import { BackendHeavyWorkerRequestSchema } from '#shared/backend/backend-runtime-contract'
import { UtilityWorkerHost } from '../utility-worker-host/utility-worker-host'
import type { HostedWorkerThread } from '../utility-worker-host/utility-worker-host-protocol'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import { JOURNAL_SQL_READER_HOST_NAME } from '../native-chat/agent-session-journal/sql-reader/journal-sql-reader-host-name'
import { setJournalSqlReaderSpawner } from '../native-chat/agent-session-journal/sql-reader/journal-sql-reader-spawn'
import { JOURNAL_READER_REPLY_CREDIT_BYTES } from '../native-chat/agent-session-journal/sql-reader/journal-sql-reader-reply-credit'
import {
  journalReaderRequestData,
  readJournalReaderRequests
} from '../native-chat/agent-session-journal/sql-reader/journal-sql-reader-requests'
import {
  readInstalledBundleState,
  recordLaunchBundleIdentity
} from '../startup/quit/installed-bundle-replacement'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import { resolveObservabilityConsent } from '../observability'
import { getLogsDirectory } from '../observability/logs-directory'
import { setHeavyWorkerHost } from '../utility-worker-host/heavy-worker-spawn'
import { HEAVY_WORKER_HOST_NAME } from '../utility-worker-host/heavy-worker-host-name'
import {
  retireWorktreeCatalogWorker,
  setWorktreeCatalogWorkerSpawner,
  shutdownWorktreeCatalogWorkerTransport
} from '../workspaces/catalog/worker/worktree-catalog-host-transport'

const WORKTREE_CATALOG_REPLY_CREDIT_BYTES = 32 * 2 ** 20

let heavyHost: UtilityWorkerHost | undefined

export function createBackendHeavyWorkers(child: UtilityProcess) {
  const jobs = new Map<number, ReturnType<UtilityWorkerHost['spawnRemote']>>()
  let closed = false
  return {
    dispose(): void {
      closed = true
      for (const end of jobs.values()) {
        end('exit')
      }
      jobs.clear()
    },
    handle(params: unknown): string | null {
      const request = BackendHeavyWorkerRequestSchema.parse(params)
      if (!heavyHost || closed) {
        throw new Error(`${HEAVY_WORKER_HOST_NAME} stopped`)
      }
      if (request.op === 'retry') {
        heavyHost.retry()
        return null
      }
      if (request.op === 'status') {
        return heavyHost.pauseMessage
      }
      const { id } = request
      if (request.op === 'terminating') {
        jobs.get(id)?.(request.unanswered ? 'unanswered' : 'terminating')
        return null
      }
      if (request.op === 'ended') {
        jobs.get(id)?.(request.reason)
        jobs.delete(id)
        return null
      }
      if (heavyHost.pauseMessage) {
        return heavyHost.pauseMessage
      }
      if (jobs.has(id)) {
        throw new Error('Duplicate background worker')
      }
      const filename = resolveWorkerThreadEntryPath(
        currentWorkerEntryLayout(__dirname),
        request.name === 'orca-claude-rewind-transcript'
          ? 'claude-conversation-fork-worker-entry.js'
          : 'workspace-space-scan-worker-entry.js'
      )
      const end = heavyHost.spawnRemote(
        { filename, name: request.name, workerData: request.workerData, ...largeSendLog() },
        (port) => child.postMessage({ type: 'heavy-worker', id }, [port]),
        (error) => {
          jobs.delete(id)
          try {
            child.postMessage({ type: 'heavy-worker', id, error: error.message })
          } catch {
            // The backend has already gone away.
          }
        }
      )
      jobs.set(id, end)
      return null
    }
  }
}

const CRASH_LIMIT = 3
const CRASH_WINDOW_MS = 5 * 60_000

function broadcast(channel: string): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(channel)
    } catch {
      // A renderer can disappear between isDestroyed() and send().
    }
  }
}

// Resolved at first spawn: the packaged layout is known only after app environment setup.
const hostEntry = (): string =>
  resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), 'utility-worker-host-entry.js')

const largeSendLog = (): { largeSendLog?: string } =>
  resolveObservabilityConsent().localFileEnabled
    ? { largeSendLog: join(getLogsDirectory(), 'worker-large-sends.ndjson') }
    : {}

/** Chat reads can hold hundreds of MB; outside main's process they can't fill its V8 cage. */
export function installElectronJournalReaderHost(): void {
  recordLaunchBundleIdentity()
  const host = new UtilityWorkerHost(
    JOURNAL_SQL_READER_HOST_NAME,
    hostEntry,
    ({ filename, name, workerData, inProcessWorkerData }) =>
      spawnWorkerThread(filename, {
        name,
        workerData:
          inProcessWorkerData && typeof workerData === 'object'
            ? { ...workerData, ...inProcessWorkerData }
            : workerData,
        execArgv: []
      }),
    (workers) => journalReaderRequestData(readJournalReaderRequests(workers)),
    undefined,
    // Hosted replies past this wait in the reader process; in-process readers use shared credit.
    JOURNAL_READER_REPLY_CREDIT_BYTES,
    'chat_reader',
    {
      keepThread: true,
      refusals: 0,
      replacesBusyHost: true,
      checkBundle: readInstalledBundleState
    }
  )
  setJournalSqlReaderSpawner((filename, workerData, inProcessWorkerData) =>
    host.spawn({
      filename,
      name: 'orca-journal-sql-reader',
      workerData,
      ...(inProcessWorkerData ? { inProcessWorkerData } : {}),
      ...largeSendLog()
    })
  )
}

/**
 * Whole-transcript parses, tree scans and worktree catalog classification share one utility
 * process, apart from chat reads, so an OOM in one never stops the other. Repeated crashes pause
 * heavy work until a user asks again, while catalog listing stays off main on an in-process worker
 * thread until the shared host resumes.
 */
export function installElectronHeavyWorkerHost(): void {
  let catalogFallback: HostedWorkerThread | undefined
  const host = new UtilityWorkerHost(
    HEAVY_WORKER_HOST_NAME,
    hostEntry,
    ({ filename, name, workerData }) => spawnWorkerThread(filename, { name, workerData }),
    undefined,
    {
      crashes: CRASH_LIMIT,
      windowMs: CRASH_WINDOW_MS,
      message: `Paused after crashing ${CRASH_LIMIT} times in 5 minutes. Try again to resume.`,
      onPause: () => broadcast(BACKGROUND_WORKER_PAUSED_CHANNEL),
      onResume: () => {
        if (catalogFallback) {
          retireWorktreeCatalogWorker(catalogFallback)
          catalogFallback = undefined
        }
        broadcast(BACKGROUND_WORKER_RESUMED_CHANNEL)
      }
    },
    undefined,
    'heavy_worker'
  )
  heavyHost = host
  app.once('will-quit', shutdownWorktreeCatalogWorkerTransport)
  ipcMain.removeHandler(BACKGROUND_WORKER_RETRY_CHANNEL)
  ipcMain.handle(BACKGROUND_WORKER_RETRY_CHANNEL, () => host.retry())
  ipcMain.removeHandler(BACKGROUND_WORKER_IS_PAUSED_CHANNEL)
  ipcMain.handle(BACKGROUND_WORKER_IS_PAUSED_CHANNEL, () => host.pauseMessage !== null)
  setHeavyWorkerHost({
    spawn: (filename, { name, workerData }) =>
      // Only tests and unbuilt sources name a URL entry; the host can load built files only.
      filename instanceof URL
        ? spawnWorkerThread(filename, { name, workerData })
        : host.spawn({ filename, name, workerData, ...largeSendLog() }),
    retry: () => host.retry(),
    pauseMessage: () => host.pauseMessage
  })
  setWorktreeCatalogWorkerSpawner(() => {
    const filename = resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      'worktree-catalog-worker-entry.js'
    )
    // A paused heavy host still keeps catalog classification off main on an in-process worker thread.
    if (host.pauseMessage !== null) {
      const fallback = spawnWorkerThread(filename, { name: 'orca-worktree-catalog' })
      catalogFallback = fallback
      fallback.once('exit', () => {
        if (catalogFallback === fallback) {
          catalogFallback = undefined
        }
      })
      return fallback
    }
    return host.spawn({
      filename,
      name: 'orca-worktree-catalog',
      relayBudgetBytes: WORKTREE_CATALOG_REPLY_CREDIT_BYTES,
      ...largeSendLog()
    })
  })
}
