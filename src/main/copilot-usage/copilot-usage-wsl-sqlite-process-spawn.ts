import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { forkProcess } from '@orca/process-host/fork-process'
import { nodeModeEnv } from '../../shared/runtime/install-sibling-require'
import {
  pickAllowedEnv,
  RUNTIME_ENV_ALLOWLIST
} from '../ai-vault/scan-service/session-scanner-service-env'

const PROCESS_ENTRY_FILENAME = 'copilot-usage-wsl-sqlite-process-entry.js'

export function copilotWslSqliteProcessForkEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  return nodeModeEnv(pickAllowedEnv(RUNTIME_ENV_ALLOWLIST, baseEnv, platform))
}

export function resolveCopilotWslSqliteProcessEntryPath(
  moduleDir: string,
  resourcesPath: string | undefined = process.resourcesPath,
  pathExists: (path: string) => boolean = existsSync
): string {
  const toUnpackedDir = (dir: string): string =>
    dir.replace(/([\\/])app\.asar(?=([\\/]|$))/, '$1app.asar.unpacked')
  for (const baseDir of [moduleDir, join(moduleDir, '..')].map(toUnpackedDir)) {
    const candidate = join(baseDir, PROCESS_ENTRY_FILENAME)
    if (pathExists(candidate)) {
      return candidate
    }
  }
  if (resourcesPath) {
    const packaged = join(resourcesPath, 'app.asar.unpacked', 'out', 'main', PROCESS_ENTRY_FILENAME)
    if (pathExists(packaged)) {
      return packaged
    }
  }
  return join(toUnpackedDir(moduleDir), PROCESS_ENTRY_FILENAME)
}

export function forkCopilotWslSqliteProcess(): ReturnType<typeof forkProcess> {
  const entryPath = resolveCopilotWslSqliteProcessEntryPath(__dirname)
  if (!existsSync(entryPath)) {
    throw new Error(`Copilot WSL SQLite process entry not found: ${entryPath}`)
  }
  return forkProcess({
    modulePath: entryPath,
    env: copilotWslSqliteProcessForkEnv(),
    execArgv: [],
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  })
}
