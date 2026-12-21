import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from './claude-profile-setup'

export type ClaudeProfileHookPermission = {
  hooks: boolean
  excludeManagedHooks: boolean
}

export type ClaudeProfileSetupJob = {
  dataRoot: string
  profile: ClaudeProfileDescriptor
  userHome: string
  userConfigDir: string | undefined
  hooks: boolean
  claudeVersion: string | undefined
  excludeManagedHooks?: boolean
}

const WORKER_FILENAME = 'claude-profile-setup-worker-entry.js'

function workerPath(): string {
  const entry = resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME)
  // Rollup can place this launcher in a shared chunk beside the worker entries.
  return [entry, join(dirname(entry), '..', WORKER_FILENAME)].find(existsSync) ?? entry
}

/** Keep large history merges and synchronous filesystem calls off main. */
export function runClaudeProfileSetupInWorker(
  job: ClaudeProfileSetupJob,
  path = workerPath(),
  timeoutMs = 60_000,
  getHookPermission?: () => ClaudeProfileHookPermission
): Promise<ClaudeProfileSetupReport> {
  return new Promise((resolve, reject) => {
    const worker = spawnWorkerThread(path, { name: 'orca-claude-profile-setup', workerData: job })
    // Bound the wait for launches blocked on this setup.
    const timer = setTimeout(() => {
      reject(new Error('Claude account setup timed out'))
      void worker.terminate()
    }, timeoutMs)
    let result:
      | { ok: true; report: ClaudeProfileSetupReport }
      | { ok: false; error: string }
      | null = null
    worker.on('message', (message) => {
      if (
        message &&
        typeof message === 'object' &&
        'type' in message &&
        message.type === 'check-permission'
      ) {
        worker.postMessage(
          getHookPermission?.() ?? {
            hooks: job.hooks,
            excludeManagedHooks: job.excludeManagedHooks === true
          }
        )
        return
      }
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
