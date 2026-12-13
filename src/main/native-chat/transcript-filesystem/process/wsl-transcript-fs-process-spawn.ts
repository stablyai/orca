import { fork, type ChildProcess } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  pickAllowedEnv,
  RUNTIME_ENV_ALLOWLIST
} from '../../../ai-vault/scan-service/session-scanner-service-env'

const PROCESS_ENTRY_FILENAME = 'wsl-transcript-fs-process-entry.js'

// Use the runtime allowlist: inherited NODE_OPTIONS may halt/inject child code, and shell secrets are unnecessary.
export function wslTranscriptFsProcessForkEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const env = pickAllowedEnv(RUNTIME_ENV_ALLOWLIST, baseEnv, platform)
  env.ELECTRON_RUN_AS_NODE = '1'
  return env
}

export async function resolveWslTranscriptFsProcessEntryPath(
  moduleDir = __dirname,
  resourcesPath: string | undefined = process.resourcesPath
): Promise<string> {
  const unpacked = moduleDir.replace(/([\\/])app\.asar(?=([\\/]|$))/, '$1app.asar.unpacked')
  // Only probe the application bundle and its unpacked copy; cwd may belong to a cloned repository.
  const candidates = [
    join(unpacked, PROCESS_ENTRY_FILENAME),
    join(unpacked, '..', PROCESS_ENTRY_FILENAME)
  ]
  if (resourcesPath) {
    candidates.push(join(resourcesPath, 'app.asar.unpacked', 'out', 'main', PROCESS_ENTRY_FILENAME))
  }
  for (const candidate of candidates) {
    if ((await stat(candidate).catch(() => undefined))?.isFile()) {
      return candidate
    }
  }
  throw new Error(`WSL transcript filesystem process entry not found: ${candidates[0]}`)
}

export function forkWslTranscriptFsProcess(entryPath: string): ChildProcess {
  return fork(entryPath, [], {
    env: wslTranscriptFsProcessForkEnv(),
    execArgv: [],
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    ...(process.platform === 'win32' ? { windowsHide: true } : {})
  })
}
