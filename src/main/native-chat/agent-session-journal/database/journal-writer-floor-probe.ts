import { runProcess } from '@orca/process-host'
import { stat } from 'node:fs/promises'
import {
  RUNTIME_ENV_ALLOWLIST,
  pickAllowedEnv
} from '../../../ai-vault/scan-service/session-scanner-service-env'
import { getForkedChildEntryPath } from '../../../worker-threads/forked-child-entry-path'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import { journalDomainDatabasePath } from './journal-database-paths'

const ENTRY_FILENAME = 'journal-writer-floor-entry.js'

type JournalWriterFloor = number | undefined | null

function parseFloor(value: unknown): JournalWriterFloor {
  return value === undefined ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
    ? value
    : null
}

async function readInDesktopChild(
  stateDirectory: string,
  signal: AbortSignal
): Promise<JournalWriterFloor> {
  const env = pickAllowedEnv(RUNTIME_ENV_ALLOWLIST, process.env, process.platform)
  const result = await runProcess({
    program: process.execPath,
    args: [getForkedChildEntryPath(ENTRY_FILENAME), stateDirectory],
    env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    signal,
    timeoutMs: null
  })
  if (signal.aborted || result.code !== 0 || result.outputTruncated) {
    return null
  }
  const reply: unknown = JSON.parse(result.stdout)
  if (!reply || typeof reply !== 'object' || !('floor' in reply)) {
    return null
  }
  return reply.floor === 'absent' ? undefined : parseFloor(reply.floor)
}

export async function probeJournalRunChatWriterFloor(
  stateDirectory: string,
  desktopSignal?: AbortSignal
): Promise<JournalWriterFloor> {
  try {
    if (!(await stat(journalDomainDatabasePath(stateDirectory))).isFile()) {
      return null
    }
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? undefined : null
  }

  try {
    if (desktopSignal) {
      return await readInDesktopChild(stateDirectory, desktopSignal)
    }
    const entry = resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), ENTRY_FILENAME)
    const worker = spawnWorkerThread(entry, {
      name: 'orca-journal-writer-floor',
      workerData: stateDirectory,
      execArgv: []
    })
    return await new Promise<JournalWriterFloor>((resolve) => {
      let floor: JournalWriterFloor = null
      worker.once('message', (value: unknown) => {
        floor = parseFloor(value)
      })
      worker.once('error', () => {
        floor = null
      })
      worker.once('exit', (code) => resolve(code === 0 ? floor : null))
    })
  } catch {
    return null
  }
}
