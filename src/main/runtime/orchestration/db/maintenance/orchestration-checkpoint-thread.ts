import { stat } from 'node:fs/promises'
import { spawnWorkerThread } from '../../../../worker-threads/worker-thread-spawn'
import type { OrchestrationDb } from '../orchestration-db'
import { checkpointWorkerSource } from './orchestration-checkpoint-worker-source'

// Checks often while other connections commit, rarely while none do, so an idle database barely wakes it.
const CHECKPOINT_BUSY_INTERVAL_MS = 250
const CHECKPOINT_IDLE_INTERVAL_MS = 5000
// A tail left by commits during a checkpoint drains in the first pause this long; until then main's backstop bounds it.
const CHECKPOINT_CATCH_UP_INTERVAL_MS = 100
// SQLite's own threshold: a checkpoint lets main's next commit restart the WAL, whose header it syncs, so
// checkpointing smaller batches would sync on main more often than before.
const CHECKPOINT_BATCH_FRAMES = 1000
// 32-byte WAL header + 1000 * (4 KiB page + 24-byte frame header); smaller WALs cannot reach CHECKPOINT_BATCH_FRAMES.
const WAL_SPAWN_THRESHOLD_BYTES = 32 + CHECKPOINT_BATCH_FRAMES * (4096 + 24)
const WAL_WATCH_POLL_MS = 5000
const WORKER_IDLE_RETIRE_MS = 10_000
// Pages per short write transaction, and the most one ask may hold the writer lock across them.
const RECLAIM_PAGES_PER_STEP = 64
// At quit, after teardown: the vacuum steps; the checkpoint of what they wrote follows, within quit's 2.5 s cap.
const RECLAIM_BUDGET_MS = 100
// 64 MiB per quit where free pages sit at the file's end; scattered ones take longer each and fewer fit.
const RECLAIM_MAX_PAGES = 16_384
// Main checkpoints only if the thread falls this far behind (~40 MiB of 4 KiB pages).
export const MAIN_CHECKPOINT_BACKSTOP_PAGES = 10_000

/**
 * For as long as the database is open, checkpoints the WAL on a worker thread instead of in main's
 * commits: an auto-checkpointing commit fsyncs the whole file, which blocked main for up to 934 ms on
 * a busy disk and turned single-row status writes into half-second stalls. Main keeps only a far
 * backstop. The worker spawns lazily once the WAL reaches a checkpointable size and retires after
 * quiet periods; a worker that fails or exits unexpectedly hands checkpoints back to main at once.
 * At the end of a clean quit the same thread returns free pages to disk, so no vacuum runs on main.
 */
export type OrchestrationCheckpointThread = {
  /** Resolves once every thread, and with it its connection, is gone. */
  stop(): Promise<void>
  /** Resolves once the thread returned what it could within its budget, or exited. */
  reclaimFreePages(): Promise<void>
  /** Probes the WAL once after a write burst without arming an idle polling timer. */
  nudge(): void
  /** Enables the periodic idle WAL watch used by full orchestration maintenance. */
  enableIdleWatch(): void
}

export function checkpointOffMainThread(
  orchestrationDb: OrchestrationDb,
  options?: { pollWhenIdle?: boolean }
): OrchestrationCheckpointThread {
  const { db } = orchestrationDb
  const main = db
    .prepare('PRAGMA database_list')
    .all()
    .find((row) => row.name === 'main')
  const filename = typeof main?.file === 'string' ? main.file : ''
  if (!filename) {
    return {
      stop: () => Promise.resolve(),
      reclaimFreePages: () => Promise.resolve(),
      nudge: () => {},
      enableIdleWatch: () => {}
    }
  }
  const walPath = `${filename}-wal`
  const previous = Number(db.pragma('wal_autocheckpoint', { simple: true }))
  let worker: ReturnType<typeof spawnWorkerThread> | null = null
  let retiringIdle: ReturnType<typeof spawnWorkerThread> | null = null
  let watchTimer: ReturnType<typeof setTimeout> | undefined
  let lastRetiredMtimeMs = -1
  let lastRetiredSize = -1
  let restored = false
  let stopped = false
  let pollWhenIdle = options?.pollWhenIdle ?? true
  let probeInFlight = false

  const clearWatch = (): void => {
    if (watchTimer !== undefined) {
      clearTimeout(watchTimer)
      watchTimer = undefined
    }
  }

  const restore = (): void => {
    clearWatch()
    if (!restored) {
      restored = true
      try {
        db.pragma(`wal_autocheckpoint = ${previous}`)
      } catch {
        // A closed database has no threshold left to restore.
      }
    }
  }

  const scheduleWatch = (): void => {
    clearWatch()
    if (!pollWhenIdle || stopped || restored || worker !== null) {
      return
    }
    watchTimer = setTimeout(() => {
      watchTimer = undefined
      void probeWal()
    }, WAL_WATCH_POLL_MS)
    watchTimer.unref()
  }

  const spawnWorker = (): void => {
    if (stopped || restored || worker !== null) {
      return
    }
    clearWatch()
    let spawned: ReturnType<typeof spawnWorkerThread>
    try {
      spawned = spawnWorkerThread(checkpointWorkerSource, {
        name: 'orca-orchestration-checkpoint',
        eval: true,
        workerData: {
          filename,
          busyMs: CHECKPOINT_BUSY_INTERVAL_MS,
          idleMs: CHECKPOINT_IDLE_INTERVAL_MS,
          batchFrames: CHECKPOINT_BATCH_FRAMES,
          catchUpMs: CHECKPOINT_CATCH_UP_INTERVAL_MS,
          idleRetireMs: WORKER_IDLE_RETIRE_MS,
          reclaimPages: RECLAIM_PAGES_PER_STEP,
          reclaimBudgetMs: RECLAIM_BUDGET_MS,
          reclaimMaxPages: RECLAIM_MAX_PAGES
        }
      })
    } catch {
      restore()
      return
    }
    worker = spawned
    spawned.on(
      'message',
      (message: { type?: unknown; walMtimeMs?: unknown; walSize?: unknown }) => {
        if (message?.type !== 'idle-exit' || worker !== spawned) {
          return
        }
        retiringIdle = spawned
        if (typeof message.walMtimeMs === 'number' && typeof message.walSize === 'number') {
          lastRetiredMtimeMs = message.walMtimeMs
          lastRetiredSize = message.walSize
        }
      }
    )
    spawned.on('error', () => {
      if (worker === spawned) {
        worker = null
      }
      restore()
    })
    spawned.on('exit', () => {
      const retired = retiringIdle === spawned
      if (retired) {
        retiringIdle = null
      }
      if (worker === spawned) {
        worker = null
      }
      if (stopped) {
        return
      }
      if (retired) {
        scheduleWatch()
        return
      }
      restore()
    })
    spawned.unref()
  }

  const probeWal = async (): Promise<void> => {
    if (probeInFlight || stopped || restored || worker !== null) {
      return
    }
    probeInFlight = true
    try {
      const info = await stat(walPath).catch(() => null)
      if (stopped || restored || worker !== null) {
        return
      }
      if (
        info &&
        info.size >= WAL_SPAWN_THRESHOLD_BYTES &&
        (info.mtimeMs !== lastRetiredMtimeMs || info.size !== lastRetiredSize)
      ) {
        spawnWorker()
        return
      }
      scheduleWatch()
    } finally {
      probeInFlight = false
    }
  }

  db.pragma(`wal_autocheckpoint = ${MAIN_CHECKPOINT_BACKSTOP_PAGES}`)
  if (pollWhenIdle) {
    void probeWal()
  }

  const nudge = (): void => {
    if (!stopped && !restored && worker === null && !probeInFlight) {
      void probeWal()
    }
  }

  const enableIdleWatch = (): void => {
    if (!pollWhenIdle) {
      pollWhenIdle = true
      if (!stopped && !restored && worker === null) {
        void probeWal()
      }
    }
  }

  let exited: Promise<void> | undefined
  const stop = (): Promise<void> => {
    if (!exited) {
      stopped = true
      forget()
      clearWatch()
      // A retiring thread may still hold its connection; wait for it too.
      const threads = new Set([worker, retiringIdle].filter((thread) => thread !== null))
      worker = null
      retiringIdle = null
      exited = Promise.all([...threads].map((thread) => thread.terminate().catch(() => {}))).then(
        () => {}
      )
      restore()
    }
    return exited
  }
  const reclaimFreePages = (): Promise<void> => {
    spawnWorker()
    const thread = worker
    return new Promise((resolve) => {
      // An exit passes its code; the thread's reply passes { type }.
      const settle = (message: number | { type?: unknown } | null): void => {
        if (typeof message === 'number' || message?.type === 'reclaimed') {
          thread?.off('message', settle).off('exit', settle)
          resolve()
        }
      }
      thread?.on('message', settle).once('exit', settle).postMessage({ type: 'reclaim' })
      if (!thread) {
        resolve()
      }
    })
  }
  // The thread's connection must not outlive this one, which a reopen would then contend with.
  const forget = orchestrationDb.onClose(stop)
  return { stop, reclaimFreePages, nudge, enableIdleWatch }
}
