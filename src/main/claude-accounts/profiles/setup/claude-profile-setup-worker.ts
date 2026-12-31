import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeConfigServerDrop } from '../../../claude/configuration/claude-config-server-drop'
import type { ClaudeProfileSetupReport } from './claude-profile-setup'

export type ClaudeProfileSetupJob = {
  dataRoot: string
  profile: ClaudeProfileDescriptor
  userHome: string
  userConfigDir: string | undefined
  hooks: boolean
  skipManagedHooks?: boolean
  resumeHooksOnly?: boolean
  claudeVersion: string | undefined
  skipsPermissionGuard?: boolean
  windowsHookHelperBlocked?: boolean
}

/** One worker per job; `configServerDrop` borrows the entry for a blocking edit of Claude's config. */
export type ClaudeProfileWorkerJob =
  | ClaudeProfileSetupJob
  | { configServerDrop: ClaudeConfigServerDrop }

const WORKER_FILENAME = 'claude-profile-setup-worker-entry.js'

async function workerPath(): Promise<string> {
  const entry = resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME)
  // Rollup can place this launcher in a shared chunk beside the worker entries.
  for (const candidate of [entry, join(dirname(entry), '..', WORKER_FILENAME)]) {
    try {
      await access(candidate)
      return candidate
    } catch {
      continue
    }
  }
  return entry
}

/** Keep large history merges and synchronous filesystem calls off main. */
export async function runClaudeProfileSetupInWorker(
  job: ClaudeProfileSetupJob,
  path?: string,
  timeoutMs = 60_000
): Promise<ClaudeProfileSetupReport> {
  return runJob(job, 'Claude account setup', timeoutMs, path ?? (await workerPath()))
}

/** After its deadline it is stopped, and this settles only once it has exited. */
export async function runClaudeConfigServerDropInWorker(
  drop: ClaudeConfigServerDrop,
  path?: string
): Promise<void> {
  const entry = path ?? (await workerPath())
  const leftMs = Math.max(0, drop.deadline - Date.now())
  await runJob({ configServerDrop: drop }, "Editing Claude Code's config", leftMs, entry, true)
}

function runJob<Report>(
  job: ClaudeProfileWorkerJob,
  label: string,
  timeoutMs: number,
  entry: string,
  settleAfterExit = false
): Promise<Report> {
  return new Promise((resolve, reject) => {
    const worker = spawnWorkerThread(entry, { name: 'orca-claude-profile-setup', workerData: job })
    let result: { ok: true; report: Report } | { ok: false; error: string } | null = null
    // Bound the wait for launches blocked on this setup.
    const timer = setTimeout(() => {
      const error = `${label} timed out`
      if (settleAfterExit) {
        result ??= { ok: false, error }
      } else {
        reject(new Error(error))
      }
      void worker.terminate()
    }, timeoutMs)
    worker.once('message', (message) => {
      result ??= message
    })
    worker.once('error', reject)
    worker.once('exit', (code) => {
      clearTimeout(timer)
      if (result?.ok) {
        resolve(result.report)
      } else {
        reject(new Error(result?.error ?? `${label} worker exited (${code})`))
      }
    })
  })
}
