import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from './claude-profile-setup'
import type {
  ClaudeProfileSettingsSessionData,
  ClaudeProfileSettingsSessionInput,
  ClaudeProfileSettingsSessionOutput
} from './claude-profile-settings-session'

/** Account setup without settings.json and hooks; a settings session syncs those in turn. */
export type ClaudeProfileSetupJob = {
  dataRoot: string
  profile: ClaudeProfileDescriptor
  userHome: string
  userConfigDir: string | undefined
}

export type ClaudeProfileWorkerData =
  | ({ kind: 'setup' } & ClaudeProfileSetupJob)
  | { kind: 'settings'; data: ClaudeProfileSettingsSessionData }

/** Main's handle on a settings session; `exited` settles only once nothing more can be written. */
export type ClaudeProfileSettingsSessionHandle = {
  post: (message: ClaudeProfileSettingsSessionInput) => void
  onMessage: (listener: (message: ClaudeProfileSettingsSessionOutput) => void) => void
  terminate: () => void
  exited: Promise<void>
}

const WORKER_FILENAME = 'claude-profile-setup-worker-entry.js'

let workerPath: Promise<string> | undefined

/** Probed once per process, asynchronously, not on every spawn. */
function resolveWorkerPath(path: string | undefined): Promise<string> {
  if (path) {
    return Promise.resolve(path)
  }
  workerPath ??= (async () => {
    const entry = resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME)
    // Rollup can place this launcher in a shared chunk beside the worker entries.
    for (const candidate of [entry, join(dirname(entry), '..', WORKER_FILENAME)]) {
      if (
        await access(candidate).then(
          () => true,
          () => false
        )
      ) {
        return candidate
      }
    }
    return entry
  })()
  return workerPath
}

function spawn(workerData: ClaudeProfileWorkerData, path: string): Worker {
  return spawnWorkerThread(path, { name: 'orca-claude-profile-setup', workerData })
}

/** Keep large history merges and synchronous filesystem calls off main. */
export async function runClaudeProfileSetupInWorker(
  job: ClaudeProfileSetupJob,
  path?: string,
  timeoutMs = 60_000
): Promise<ClaudeProfileSetupReport> {
  const resolved = await resolveWorkerPath(path)
  return new Promise((resolve, reject) => {
    const worker = spawn({ kind: 'setup', ...job }, resolved)
    let timedOut = false
    // Bound the wait for launches blocked on this setup; settle on exit so removal never deletes
    // a folder this worker is still writing.
    const timer = setTimeout(() => {
      timedOut = true
      void worker.terminate()
    }, timeoutMs)
    let result:
      | { ok: true; report: ClaudeProfileSetupReport }
      | { ok: false; error: string }
      | null = null
    worker.once('message', (message) => {
      result = message
    })
    worker.once('error', (error) => {
      result ??= { ok: false, error: String(error) }
    })
    worker.once('exit', (code) => {
      clearTimeout(timer)
      if (timedOut) {
        reject(new Error('Claude account setup timed out'))
      } else if (result?.ok) {
        resolve(result.report)
      } else {
        reject(new Error(result?.error ?? `Claude account setup worker exited (${code})`))
      }
    })
  })
}

export async function openClaudeProfileSettingsSessionInWorker(
  data: ClaudeProfileSettingsSessionData,
  path?: string
): Promise<ClaudeProfileSettingsSessionHandle> {
  const worker = spawn({ kind: 'settings', data }, await resolveWorkerPath(path))
  const exited = new Promise<void>((resolve) => worker.once('exit', () => resolve()))
  worker.on('error', (error) => {
    console.warn('[claude-profile] Account settings worker failed:', error)
  })
  return {
    post: (message) => worker.postMessage(message),
    onMessage: (listener) => worker.on('message', listener),
    terminate: () => void worker.terminate(),
    exited
  }
}
