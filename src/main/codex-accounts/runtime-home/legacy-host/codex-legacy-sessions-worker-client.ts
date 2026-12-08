import { access, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  withTimeout,
  withTimeoutResult
} from '../../../../shared/concurrency/promise-timeout-fallback'
import { spawnHeavyWorker } from '../../../utility-worker-host/heavy-worker-spawn'
import type { HostedWorkerThread } from '../../../utility-worker-host/utility-worker-host-protocol'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import type { LegacySessionMigrationInput } from './legacy-session-copy'

const WORKER_FILENAME = 'codex-legacy-sessions-worker-entry.js'
export const LEGACY_SESSION_MIGRATION_TIMEOUT_MS = 5 * 60_000
const TERMINATE_GRACE_MS = 5_000

type WorkerMessage =
  | { type: 'progress' }
  | { type: 'conflict-created'; path: string }
  | { type: 'done'; ok: true }
  | { type: 'done'; ok: false; error?: string }
  | { ok: true }
  | { ok: false; error?: string }

async function resolveLegacySessionsWorkerEntry(): Promise<string | URL> {
  const compiled = resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    WORKER_FILENAME
  )
  for (const candidate of [compiled, join(dirname(compiled), '..', WORKER_FILENAME)]) {
    try {
      await access(candidate)
      return candidate
    } catch {
      // Try next compiled layout, then fall back to TS entry in tests.
    }
  }
  return new URL('./codex-legacy-sessions-worker-entry.ts', import.meta.url)
}

async function removeCreatedConflictsBounded(
  paths: readonly string[],
  budgetMs: number,
  removeFile: (path: string) => Promise<void>
): Promise<void> {
  const deadline = performance.now() + budgetMs
  for (const path of paths) {
    const remainingMs = deadline - performance.now()
    if (remainingMs <= 0) {
      break
    }
    const result = await withTimeoutResult(
      removeFile(path).catch(() => undefined),
      remainingMs
    )
    if (!result.ok) {
      break
    }
  }
}

export async function runLegacySessionMigrationInWorker(
  input: LegacySessionMigrationInput,
  options?: {
    timeoutMs?: number
    terminateGraceMs?: number
    spawnWorker?: (workerData: LegacySessionMigrationInput) => HostedWorkerThread
    removeFile?: (path: string) => Promise<void>
  }
): Promise<void> {
  const timeoutMs = options?.timeoutMs ?? LEGACY_SESSION_MIGRATION_TIMEOUT_MS
  const terminateGraceMs = options?.terminateGraceMs ?? TERMINATE_GRACE_MS
  const worker = options?.spawnWorker
    ? options.spawnWorker(input)
    : spawnHeavyWorker(await resolveLegacySessionsWorkerEntry(), {
        name: 'orca-codex-legacy-sessions',
        workerData: input
      })
  const createdConflictPaths: string[] = []
  let succeeded = false
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const settle = (fn: () => void): void => {
        if (settled) {
          return
        }
        settled = true
        fn()
      }
      const armInactivityTimer = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer)
        }
        timer = setTimeout(() => {
          settle(() =>
            reject(
              new Error(
                `Codex legacy session migration timed out after ${timeoutMs}ms without progress`
              )
            )
          )
        }, timeoutMs)
        timer.unref()
      }
      armInactivityTimer()

      const onMessage = (message: WorkerMessage): void => {
        if (!message || typeof message !== 'object') {
          return
        }
        if ('type' in message && message.type === 'progress') {
          armInactivityTimer()
          return
        }
        if ('type' in message && message.type === 'conflict-created') {
          armInactivityTimer()
          if (typeof message.path === 'string') {
            createdConflictPaths.push(message.path)
          }
          return
        }
        if ('ok' in message && message.ok === true) {
          succeeded = true
          settle(resolve)
          return
        }
        const errorText =
          'error' in message && typeof message.error === 'string'
            ? message.error
            : 'Codex legacy session migration worker failed'
        settle(() => reject(new Error(errorText)))
      }
      worker.on('message', onMessage)
      worker.once('error', (error: Error) => {
        settle(() => reject(error))
      })
      worker.once('exit', (code: number) => {
        settle(() =>
          reject(
            new Error(
              `Codex legacy session migration worker exited with code ${code} before replying`
            )
          )
        )
      })
    })
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
    worker.removeAllListeners()
    await withTimeout(
      worker.terminate().catch(() => undefined),
      terminateGraceMs,
      undefined
    )
    if (!succeeded && createdConflictPaths.length > 0) {
      const removeFile = options?.removeFile ?? ((path: string) => rm(path, { force: true }))
      await removeCreatedConflictsBounded(createdConflictPaths, terminateGraceMs, removeFile)
    }
  }
}
