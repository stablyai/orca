import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, delimiter } from 'node:path'
import { copyVibeHistoryStore } from './vibe-history-snapshot'
import {
  readVibeHistoryProcess,
  VibeHistoryExitUnprovenError,
  type VibeHistoryRead
} from './vibe-history-process'
import { VibeStoredSessionError } from './vibe-stored-session-error'
import { AiVaultScanIssueError } from '../ai-vault/parsing/session-scan-issues'
import { aiVaultScanIssueText } from '../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import { resolveExecutableCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import {
  pickAllowedEnv,
  RUNTIME_ENV_ALLOWLIST
} from '../ai-vault/scan-service/session-scanner-service-env'
import { resolvePathEnvKey } from '../pty/environment/windows-path-segment-merge'

export async function readVibeStoredHistory(
  directory: string,
  sessionId: string,
  signal?: AbortSignal,
  read: VibeHistoryRead = 'entries'
) {
  const deadline = AbortSignal.timeout(90_000)
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
  try {
    const result = await readPrivateHistory(directory, sessionId, combined, read)
    combined.throwIfAborted()
    return result
  } catch (error) {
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
  const home = await mkdtemp(join(tmpdir(), 'orca-vibe-history-'))
  let remove = true
  const cleanup = () => rm(home, { recursive: true, force: true })
  try {
    await copyVibeHistoryStore(directory, home, sessionId, signal)
    await writeFile(join(home, 'config.toml'), '[session_logging]\ngenerate_titles = false\n', {
      mode: 0o600
    })
    return await readVibeHistoryProcess(
      command,
      home,
      {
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
      },
      sessionId,
      signal,
      read
    )
  } catch (error) {
    if (error instanceof VibeHistoryExitUnprovenError) {
      remove = false
      void error.exited
        .then(cleanup)
        .catch((cause: unknown) =>
          console.warn('[vibe] Could not remove private history copy', cause)
        )
    }
    throw error
  } finally {
    if (remove) {
      await cleanup()
    }
  }
}
