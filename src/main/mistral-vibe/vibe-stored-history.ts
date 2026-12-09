import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { join, delimiter } from 'node:path'
import { stringify } from 'smol-toml'
import { copyVibeHistoryStore } from './vibe-history-snapshot'
import type { VibeObject } from './vibe-wire-values'
import { readVibeHistoryProcess, VibeHistoryExitUnprovenError } from './vibe-history-process'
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
  readSession = false
): Promise<VibeObject[]> {
  signal = AbortSignal.any([AbortSignal.timeout(90_000), ...(signal ? [signal] : [])])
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
  if (!command) {
    throw new Error('Install Mistral Vibe 3.2.1 or later to read saved conversations.')
  }
  const home = await mkdtemp(join(tmpdir(), 'orca-vibe-history-'))
  let remove = true
  try {
    const save = await copyVibeHistoryStore(directory, home, sessionId, signal)
    await writeFile(
      join(home, 'config.toml'),
      stringify({
        session_logging: { save_dir: save, generate_titles: false }
      }),
      { mode: 0o600 }
    )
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
      readSession
    )
  } catch (error) {
    remove = !(error instanceof VibeHistoryExitUnprovenError)
    throw error
  } finally {
    if (remove) {
      await rm(home, { recursive: true, force: true })
    }
  }
}
