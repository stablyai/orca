import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, delimiter } from 'node:path'
import { copyVibeHistoryStore } from './vibe-history-snapshot'
import { readVibeHistoryProcess, type VibeHistoryRead } from './vibe-history-process'
import { acquireVibeHistoryLease } from './vibe-history-worker-lease'
import { VibeStoredSessionError } from './vibe-stored-session-error'
import { AiVaultScanIssueError } from '../../../ai-vault/parsing/session-scan-issues'
import { aiVaultScanIssueText } from '../../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import { resolveExecutableCommandAsync } from '../../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import {
  pickAllowedEnv,
  RUNTIME_ENV_ALLOWLIST
} from '../../../ai-vault/scan-service/session-scanner-service-env'
import { resolvePathEnvKey } from '../../../pty/environment/windows-path-segment-merge'

export async function readVibeStoredHistory(
  directory: string,
  sessionId: string,
  signal?: AbortSignal,
  read: VibeHistoryRead = 'entries'
) {
  const deadline = AbortSignal.timeout(90_000)
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
  try {
    const result = await waitForPromiseWithSignal(
      readPrivateHistory(directory, sessionId, combined, read),
      signal
    )
    combined.throwIfAborted()
    return result
  } catch (error) {
    signal?.throwIfAborted()
    // A deadline is store-local only after the lease has released its child and private home.
    if (deadline.aborted && error === deadline.reason) {
      throw new VibeStoredSessionError('Vibe history read timed out', { cause: error })
    }
    throw error
  }
}

async function readPrivateHistory(
  directory: string,
  sessionId: string,
  signal: AbortSignal,
  read: VibeHistoryRead
) {
  signal.throwIfAborted()
  const env = pickAllowedEnv(RUNTIME_ENV_ALLOWLIST, process.env, process.platform)
  const key = resolvePathEnvKey(env, process.platform)
  env[key] = [env[key], process.env.UV_TOOL_BIN_DIR, join(homedir(), '.local', 'bin')]
    .filter(Boolean)
    .join(delimiter)
  const command = await resolveExecutableCommandAsync('vibe-app-server', {
    pathEnv: env[key],
    signal
  })
  signal.throwIfAborted()
  if (!command) {
    throw new AiVaultScanIssueError(
      aiVaultScanIssueText('vibeHistoryReaderMissing', {
        params: { command: 'vibe-app-server', version: '3.2.1' }
      })
    )
  }
  const lease = acquireVibeHistoryLease()
  try {
    const home = await lease.home
    await copyVibeHistoryStore(directory, home, sessionId, signal)
    await writeFile(join(home, 'config.toml'), '[session_logging]\ngenerate_titles = false\n', {
      mode: 0o600
    })
    signal.throwIfAborted()
    const child = await lease.start(command, {
      ...env,
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      XDG_CONFIG_HOME: home,
      XDG_DATA_HOME: home,
      XDG_CACHE_HOME: home,
      VIBE_HOME: home,
      VIBE_TOKEN_STORE: 'file',
      VIBE_TEST_DISABLE_KEYRING: '1'
    })
    return await readVibeHistoryProcess(child, sessionId, signal, read)
  } finally {
    await lease.release()
  }
}
