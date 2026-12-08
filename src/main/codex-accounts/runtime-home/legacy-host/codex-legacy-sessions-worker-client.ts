import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { spawnHeavyWorker } from '../../../utility-worker-host/heavy-worker-spawn'
import type { HostedWorkerThread } from '../../../utility-worker-host/utility-worker-host-protocol'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import type { LegacySessionMigrationInput } from './legacy-session-copy'

const WORKER_FILENAME = 'codex-legacy-sessions-worker-entry.js'
export const LEGACY_SESSION_MIGRATION_TIMEOUT_MS = 5 * 60_000

type WorkerReply = { ok: true } | { ok: false; error?: string }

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

export async function runLegacySessionMigrationInWorker(
  input: LegacySessionMigrationInput,
  options?: {
    timeoutMs?: number
    spawnWorker?: (workerData: LegacySessionMigrationInput) => HostedWorkerThread
  }
): Promise<void> {
  const timeoutMs = options?.timeoutMs ?? LEGACY_SESSION_MIGRATION_TIMEOUT_MS
  const worker = options?.spawnWorker
    ? options.spawnWorker(input)
    : spawnHeavyWorker(await resolveLegacySessionsWorkerEntry(), {
        name: 'orca-codex-legacy-sessions',
        workerData: input
      })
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
      timer = setTimeout(() => {
        settle(() =>
          reject(new Error(`Codex legacy session migration timed out after ${timeoutMs}ms`))
        )
      }, timeoutMs)
      timer.unref()
      worker.once('message', (reply: WorkerReply) => {
        if (reply && typeof reply === 'object' && reply.ok === true) {
          settle(resolve)
          return
        }
        const message =
          reply && typeof reply === 'object' && 'error' in reply && typeof reply.error === 'string'
            ? reply.error
            : 'Codex legacy session migration worker failed'
        settle(() => reject(new Error(message)))
      })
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
    await worker.terminate().catch(() => undefined)
  }
}
