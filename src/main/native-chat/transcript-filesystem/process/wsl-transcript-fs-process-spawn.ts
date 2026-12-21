import { fork, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import {
  desktopAppResourcesPathEnv,
  resolveDesktopBunAotRuntimePath
} from '../../../../shared/runtime/desktop-bun-aot-runtime'
import { deleteEnvKeys, nodeModeEnv } from '../../../../shared/runtime/install-sibling-require'
import { buildOrcaInternalChildArgs } from '../../../../shared/runtime/orcad-internal-child'
import {
  pickAllowedEnv,
  RUNTIME_ENV_ALLOWLIST
} from '../../../ai-vault/scan-service/session-scanner-service-env'
import { isBunCompiledHostProcess } from '../../../worker-threads/worker-thread-spawn'
import { WSL_TRANSCRIPT_FS_STRUCTURED_IPC_ENV } from './wsl-transcript-fs-process-protocol'
import { markStructuredJsonWslTranscriptFsChild } from './wsl-transcript-fs-process-slot'

const PROCESS_ENTRY_FILENAME = 'wsl-transcript-fs-process-entry.js'

// Use the runtime allowlist: inherited NODE_OPTIONS may halt/inject child code, and shell secrets are unnecessary.
export function wslTranscriptFsProcessForkEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  return nodeModeEnv(pickAllowedEnv(RUNTIME_ENV_ALLOWLIST, baseEnv, platform))
}

export function resolveWslTranscriptFsAotLaunch(
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): {
  program: string
  args: string[]
  env: NodeJS.ProcessEnv
  serialization: 'json' | 'advanced'
} | null {
  const bunCompiledHost = isBunCompiledHostProcess()
  const desktopAotRuntime = bunCompiledHost ? null : resolveDesktopBunAotRuntimePath()
  const program = bunCompiledHost ? process.execPath : desktopAotRuntime
  if (!program) {
    return null
  }
  const serialization = desktopAotRuntime ? 'json' : 'advanced'
  const env: NodeJS.ProcessEnv = {
    ...wslTranscriptFsProcessForkEnv(baseEnv, platform),
    ...desktopAppResourcesPathEnv(),
    ...(serialization === 'json' ? { [WSL_TRANSCRIPT_FS_STRUCTURED_IPC_ENV]: '1' } : {})
  }
  deleteEnvKeys(env, ['ELECTRON_RUN_AS_NODE', 'BUN_BE_BUN', 'BUN_OPTIONS'])
  env.BUN_OPTIONS = '--smol'
  return {
    program,
    args: buildOrcaInternalChildArgs('wsl-transcript-fs-process-entry'),
    env,
    // Node↔Bun IPC uses structured JSON serialization; Bun↔Bun keeps advanced serialization.
    serialization
  }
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
  // Fail closed beside this bundle. Never fork from process.cwd(): a cloned repo could plant out/main/<entry>.js.
  return join(toUnpackedDir(moduleDir), PROCESS_ENTRY_FILENAME)
}

export function forkWslTranscriptFsProcess(): ChildProcess {
  const aotLaunch = resolveWslTranscriptFsAotLaunch()
  if (aotLaunch) {
    const child = spawnProcess({
      program: aotLaunch.program,
      args: aotLaunch.args,
      cwd: dirname(aotLaunch.program),
      env: aotLaunch.env,
      serialization: aotLaunch.serialization,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    })
    if (aotLaunch.serialization === 'json') {
      markStructuredJsonWslTranscriptFsChild(child)
    }
    return child
  }
  const entryPath = resolveWslTranscriptFsProcessEntryPath(__dirname)
  if (!existsSync(entryPath)) {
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
