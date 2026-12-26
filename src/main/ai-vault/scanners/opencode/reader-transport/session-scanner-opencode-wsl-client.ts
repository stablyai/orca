import type { AiVaultSession } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  waitForPromiseWithSignal,
  throwIfSignalAborted
} from '../../../../../shared/concurrency/abort-signal-reason'
import { buildWslExecArgs } from '../../../../../shared/shell/wsl/wsl-login-shell-command'
import { parseWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { resolveWslExecutablePathAsync } from '../../../../wsl/execution/wsl-executable-path'
import { resolveWslInteropSpawnCwdAsync } from '../../../../wsl/execution/wsl-interop-spawn-directory'
import { waitForWslProcessesInCloseGrace } from '../../../../wsl/execution/wsl-command-channel'
import { admitWslTranscriptPath } from '../../../../native-chat/transcript-filesystem/wsl-transcript-running-admission'
import { noteWslDistroMayHaveStopped } from '../../../../wsl/discovery/wsl-background-distro-gate'
import { createOpenCodeSqliteProcessClient } from './session-scanner-opencode-sqlite-process-client'
import { OPENCODE_SQLITE_PROCESS_TIMEOUT_EXIT_CODE } from './session-scanner-opencode-sqlite-process-framing'
import type { OpenCodeSqliteWorkerClient } from './session-scanner-opencode-sqlite-worker-client'
import { reportGuestReaderFailure } from './opencode-wsl-guest-reader-failure'
import type { OpenCodeWslRuntime } from './session-scanner-opencode-wsl-runtime'
import { buildRelayAiVaultServiceEnv } from '../../../scan-service/session-scanner-service-env'
import { AiVaultScanIssueError } from '../../../parsing/session-scan-issues'
import {
  AI_VAULT_SCAN_ISSUE_COPY,
  aiVaultScanIssueText
} from '../../../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'

const runtimes = new Map<string, OpenCodeWslRuntime>()
const clients = new Map<string, OpenCodeSqliteWorkerClient>()

export function configureOpenCodeWslReaders(entries: readonly OpenCodeWslRuntime[]): void {
  const present = new Set(entries.map((entry) => entry.distro.toLowerCase()))
  for (const key of runtimes.keys()) {
    if (!present.has(key)) {
      clients.get(key)?.dispose()
      clients.delete(key)
      runtimes.delete(key)
    }
  }
  for (const entry of entries) {
    const key = entry.distro.toLowerCase()
    const previous = runtimes.get(key)
    if (
      previous?.executable !== entry.executable ||
      previous?.readerPath !== entry.readerPath ||
      previous?.error !== entry.error
    ) {
      clients.get(key)?.dispose()
      clients.delete(key)
      runtimes.set(key, entry)
    }
  }
}

/** Add or upgrade WSL readers for title lookups without evicting other distros or downgrading ready clients. */
export function mergeOpenCodeWslReaders(entries: readonly OpenCodeWslRuntime[]): void {
  for (const entry of entries) {
    const key = entry.distro.toLowerCase()
    const prev = runtimes.get(key)
    if (prev?.executable && !entry.executable) {
      continue
    }
    if (
      prev?.executable !== entry.executable ||
      prev?.readerPath !== entry.readerPath ||
      prev?.error !== entry.error
    ) {
      clients.get(key)?.dispose()
      clients.delete(key)
      runtimes.set(key, entry)
    }
  }
}

/** Process exit: retire every reader and let each wsl.exe end its WSL session before Windows kills it. */
export async function closeOpenCodeWslReaders(): Promise<void> {
  for (const client of clients.values()) {
    client.dispose()
  }
  clients.clear()
  await waitForWslProcessesInCloseGrace()
}

export function openCodeWslPath(path: string): ReturnType<typeof parseWslUncPath> {
  return process.platform === 'win32' ? parseWslUncPath(path) : null
}

export function existingOpenCodeWslClient(distro: string): OpenCodeSqliteWorkerClient | undefined {
  return clients.get(distro.toLowerCase())
}

export async function openCodeWslClient(
  distro: string,
  dbPath: string,
  signal?: AbortSignal
): Promise<OpenCodeSqliteWorkerClient> {
  throwIfSignalAborted(signal)
  const key = distro.toLowerCase()
  const runtime = runtimes.get(key)
  if (!runtime) {
    throw new AiVaultScanIssueError(aiVaultScanIssueText('openCodeWslReaderNotPrepared'))
  }
  if (runtime.error !== undefined) {
    // The preparing placeholder is Orca's own table text; real setup failures stay verbatim.
    throw runtime.error === AI_VAULT_SCAN_ISSUE_COPY.openCodeWslReaderPreparing
      ? new AiVaultScanIssueError(aiVaultScanIssueText('openCodeWslReaderPreparing'))
      : new Error(runtime.error)
  }
  let client = clients.get(key)
  if (!client) {
    const [executable, cwd] = await Promise.all([
      resolveWslExecutablePathAsync(),
      resolveWslInteropSpawnCwdAsync()
    ])
    throwIfSignalAborted(signal)
    if (runtimes.get(key) !== runtime) {
      return openCodeWslClient(distro, dbPath, signal)
    }
    client = clients.get(key)
    if (!client) {
      client = createOpenCodeSqliteProcessClient({
        executable,
        args: buildWslExecArgs(distro, [runtime.executable, runtime.readerPath]),
        cwd,
        env: { ...buildRelayAiVaultServiceEnv(), WSL_UTF8: '1' },
        async beforeSpawn(spawnSignal) {
          // A `--exec` of a stopped distro boots it; every respawn asks again.
          await waitForPromiseWithSignal(admitWslTranscriptPath(dbPath), spawnSignal)
        },
        // The reader dying may mean its distro stopped: a respawn must not trust an older running read.
        onUnexpectedExit: (code) => {
          noteWslDistroMayHaveStopped(distro)
          if (runtime.isGuestProgram && code !== 0) {
            reportGuestReaderFailure({
              distro,
              reason: code === OPENCODE_SQLITE_PROCESS_TIMEOUT_EXIT_CODE ? 'timed_out' : 'crashed',
              code
            })
          }
        },
        onOverdue: () => {
          if (runtime.isGuestProgram) {
            reportGuestReaderFailure({ distro, reason: 'timed_out', code: null })
          }
        }
      })
      clients.set(key, client)
    }
  }
  return client
}

/** Keep database reads Windows-addressable and the working directory native to its host. */
export function mapOpenCodeWslSession(
  session: AiVaultSession | null,
  dbPath: string
): AiVaultSession | null {
  if (!session) {
    return null
  }
  return {
    ...session,
    id: `${session.executionHostId}:${session.agent}:${session.sessionId}:${dbPath}`,
    filePath: dbPath,
    executionHostPlatform: 'linux'
  }
}
