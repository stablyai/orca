import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import { isClaudeSideloadingRefused } from '../../../claude/configuration/claude-sideload-policy'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from './claude-profile-setup'

export type ClaudeProfileSetupJob = {
  dataRoot: string
  profile: ClaudeProfileDescriptor
  userHome: string
  userConfigDir: string | undefined
  hooks: boolean
  claudeVersion: string | undefined
}

/** False leaves the account's hooks to the plugin panes attach, as the default home's install does. */
export type ClaudeProfileSetupWorkerData = ClaudeProfileSetupJob & { settingsHooks: boolean }

const WORKER_FILENAME = 'claude-profile-setup-worker-entry.js'

function workerPath(): string {
  const entry = resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME)
  // Rollup can place this launcher in a shared chunk beside the worker entries.
  return [entry, join(dirname(entry), '..', WORKER_FILENAME)].find(existsSync) ?? entry
}

/** Keep large history merges and synchronous filesystem calls off main. */
export async function runClaudeProfileSetupInWorker(
  job: ClaudeProfileSetupJob,
  path = workerPath(),
  timeoutMs = 60_000
): Promise<ClaudeProfileSetupReport> {
  // The account's own managed settings can refuse plugin folders, so each profile is checked.
  const settingsHooks =
    !job.hooks || (await isClaudeSideloadingRefused({ configDir: job.profile.home }))
  const workerData: ClaudeProfileSetupWorkerData = { ...job, settingsHooks }
  return await new Promise((resolve, reject) => {
    const worker = spawnWorkerThread(path, { name: 'orca-claude-profile-setup', workerData })
    // Bound the wait for launches blocked on this setup.
    const timer = setTimeout(() => {
      reject(new Error('Claude account setup timed out'))
      void worker.terminate()
    }, timeoutMs)
    let result:
      | { ok: true; report: ClaudeProfileSetupReport }
      | { ok: false; error: string }
      | null = null
    worker.once('message', (message) => {
      result = message
    })
    worker.once('error', reject)
    worker.once('exit', (code) => {
      clearTimeout(timer)
      if (result?.ok) {
        resolve(result.report)
      } else {
        reject(new Error(result?.error ?? `Claude account setup worker exited (${code})`))
      }
    })
  })
}
