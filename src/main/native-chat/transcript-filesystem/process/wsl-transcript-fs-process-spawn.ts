import { fork, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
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

export function resolveWslTranscriptFsProcessEntryPath(
  moduleDir: string,
  resourcesPath: string | undefined = process.resourcesPath,
  pathExists: (path: string) => boolean = existsSync
): string {
  // Probe out/main and chunks; scanner Node children lack resourcesPath and need unpacked __dirname paths.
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
  return join(process.cwd(), 'out', 'main', PROCESS_ENTRY_FILENAME)
}

let cachedWslTranscriptEntry: { path: string; exists: boolean } | null = null

function getWslTranscriptFsCandidates(
  moduleDir: string,
  resourcesPath: string | undefined = process.resourcesPath
): string[] {
  const toUnpackedDir = (dir: string): string =>
    dir.replace(/([\\/])app\.asar(?=([\\/]|$))/, '$1app.asar.unpacked')
  const candidates = [moduleDir, join(moduleDir, '..')]
    .map(toUnpackedDir)
    .map((dir) => join(dir, PROCESS_ENTRY_FILENAME))
  if (resourcesPath) {
    candidates.push(join(resourcesPath, 'app.asar.unpacked', 'out', 'main', PROCESS_ENTRY_FILENAME))
  }
  candidates.push(join(process.cwd(), 'out', 'main', PROCESS_ENTRY_FILENAME))
  return candidates
}

void (async () => {
  const candidates = getWslTranscriptFsCandidates(__dirname)
  for (const candidate of candidates) {
    const ok = await access(candidate).then(
      () => true,
      () => false
    )
    if (ok) {
      cachedWslTranscriptEntry = { path: candidate, exists: true }
      return
    }
  }
  cachedWslTranscriptEntry = { path: candidates[0]!, exists: false }
})()

export function forkWslTranscriptFsProcess(): ChildProcess {
  const entryPath = cachedWslTranscriptEntry?.path ?? getWslTranscriptFsCandidates(__dirname)[0]!
  if (cachedWslTranscriptEntry !== null && !cachedWslTranscriptEntry.exists) {
    throw new Error(`WSL transcript filesystem process entry not found: ${entryPath}`)
  }
  return fork(entryPath, [], {
    env: wslTranscriptFsProcessForkEnv(),
    execArgv: [],
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    ...(process.platform === 'win32' ? { windowsHide: true } : {})
  })
}
