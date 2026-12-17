import { readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SHARE_ENV } from 'node:worker_threads'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import { WorkerThreadRequestQueue } from '../../worker-threads/worker-thread-request-queue'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import { parseSshConfig, type loadUserSshConfigWithText } from './ssh-config-parser'

type Config = ReturnType<typeof loadUserSshConfigWithText>

const MAX_INLINE_CONFIG_BYTES = 4096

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

export async function readSshConfigForImport(signal?: AbortSignal): Promise<Config> {
  // Avoid starting a worker for absent or small standalone configs. Keep Include expansion off main.
  const configPath = join(homedir(), '.ssh', 'config')
  try {
    const path = await realpath(configPath)
    const info = await stat(path)
    if (info.isFile() && info.size <= MAX_INLINE_CONFIG_BYTES) {
      const raw = await readFile(path, { encoding: 'utf8', signal })
      if (raw.length <= MAX_INLINE_CONFIG_BYTES && !/^\s*include[=\s]/im.test(raw)) {
        const text = raw.replaceAll('\r\n', '\n')
        return { hosts: parseSshConfig(text), text }
      }
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { hosts: [], text: '' }
    }
    // Defer other errors to the normal loader so it retains its warning and recovery behavior.
  }
  try {
    const response = await requests.dispatch((id) => ({ id }), 30_000, signal)
    return response.config
  } catch (cause) {
    signal?.throwIfAborted()
    throw new Error('Could not read SSH config. Try syncing again.', { cause })
  }
}
