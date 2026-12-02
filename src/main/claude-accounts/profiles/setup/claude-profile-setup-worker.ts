import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Worker } from 'node:worker_threads'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileReport } from '../claude-profile-report'
import type { ClaudeProfileSetupReport } from './claude-profile-setup'
import type {
  ClaudeProfileSettingsSessionData,
  ClaudeProfileSettingsSessionInput,
  ClaudeProfileSettingsSessionOutput
} from './claude-profile-settings-session'

/** Account setup; its settings and hooks step runs first, in the writer turn main grants. */
export type ClaudeProfileSetupJob = {
  dataRoot: string
  profile: ClaudeProfileDescriptor
  userHome: string
  userConfigDir: string | undefined
  hooks: boolean
  claudeVersion: string | undefined
}

/** Main's side of a setup worker's settings step. */
export type ClaudeProfileSetupTurn = {
  /**
   * 'go' once this worker holds the writer turn, which lasts until `finished`; 'skip' when the
   * account's settings are synced elsewhere. `finished` settles when the step reports or the
   * worker exits.
   */
  request: (firstSetup: boolean, finished: Promise<void>) => Promise<'go' | 'skip'>
  /** The step's report; null when the worker ended without one. */
  done: (report: ClaudeProfileReport | null) => void
}

export type ClaudeProfileSetupWorkerOutput =
  | { type: 'settings-turn'; firstSetup: boolean }
  | { type: 'settings-done'; report: ClaudeProfileReport }
  | { type: 'result'; ok: true; report: ClaudeProfileSetupReport }
  | { type: 'result'; ok: false; error: string }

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
  turn: ClaudeProfileSetupTurn,
  path?: string,
  timeoutMs = 60_000
): Promise<ClaudeProfileSetupReport> {
  const resolved = await resolveWorkerPath(path).catch((error: unknown) => {
    turn.done(null)
    throw error
  })
  return new Promise((resolve, reject) => {
    const worker = spawn({ kind: 'setup', ...job }, resolved)
    const step = Promise.withResolvers<void>()
    let stepReport: ClaudeProfileReport | null = null
    let timedOut = false
    // Bound the wait for launches blocked on this setup; settle on exit so removal never deletes
    // a folder this worker is still writing.
    const timer = setTimeout(() => {
      timedOut = true
      void worker.terminate()
    }, timeoutMs)
    let result: Extract<ClaudeProfileSetupWorkerOutput, { type: 'result' }> | null = null
    worker.on('message', (message: ClaudeProfileSetupWorkerOutput) => {
      if (message.type === 'settings-turn') {
        void turn.request(message.firstSetup, step.promise).then(
          (answer) =>
            worker.postMessage({ type: answer === 'go' ? 'settings-go' : 'settings-skip' }),
          () => worker.postMessage({ type: 'settings-skip' })
        )
      } else if (message.type === 'settings-done') {
        stepReport = message.report
        step.resolve()
      } else {
        result = message
      }
    })
    worker.once('error', (error) => {
      result ??= { type: 'result', ok: false, error: String(error) }
    })
    worker.once('exit', (code) => {
      clearTimeout(timer)
      // The writer turn ends only now if the step never reported.
      step.resolve()
      turn.done(stepReport)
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
