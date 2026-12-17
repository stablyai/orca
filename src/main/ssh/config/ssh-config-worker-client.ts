import { SHARE_ENV } from 'node:worker_threads'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import { WorkerThreadRequestQueue } from '../../worker-threads/worker-thread-request-queue'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import type { loadUserSshConfigWithText } from './ssh-config-parser'

type Config = ReturnType<typeof loadUserSshConfigWithText>

const requests = new WorkerThreadRequestQueue<{ id: number }, { id: number; config: Config }>({
  factory: () =>
    spawnWorkerThread(
      resolveWorkerThreadEntryPath(
        currentWorkerEntryLayout(__dirname),
        'ssh-config-worker-entry.js'
      ),
      { name: 'orca-ssh-config', env: SHARE_ENV }
    ),
  idleTeardownMs: 60_000,
  maxConsecutiveDeaths: 3,
  createUnavailableError: (message) => new Error(message),
  describeTimeout: (ms) => `SSH config read timed out after ${ms}ms`,
  describeExit: (code) => `SSH config worker exited with code ${code}`,
  describeCrashLoop: (error) => `SSH config worker crashed repeatedly (${error})`,
  onUnavailable: (error) => console.warn('[ssh] Config worker unavailable', error)
})

export async function readSshConfigForImport(): Promise<Config> {
  const response = await requests.dispatch((id) => ({ id }), 30_000)
  return response.config
}
