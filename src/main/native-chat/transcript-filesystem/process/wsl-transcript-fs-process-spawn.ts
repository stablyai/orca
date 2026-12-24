import { fork, type ChildProcess } from 'node:child_process'
import { stat } from 'node:fs/promises'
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

type AotTarget = { program: string; serialization: 'json' | 'advanced' }
export type WslTranscriptFsLaunch = AotTarget | string

export function resolveWslTranscriptFsAotTarget(): AotTarget | null {
  if (isBunCompiledHostProcess()) {
    return { program: process.execPath, serialization: 'advanced' }
  }
  const program = resolveDesktopBunAotRuntimePath()
  return program ? { program, serialization: 'json' } : null
}

function forkAotProcess({ program, serialization }: AotTarget): ChildProcess {
  const env: NodeJS.ProcessEnv = {
    ...wslTranscriptFsProcessForkEnv(),
    ...desktopAppResourcesPathEnv(),
    ...(serialization === 'json' ? { [WSL_TRANSCRIPT_FS_STRUCTURED_IPC_ENV]: '1' } : {})
  }
  deleteEnvKeys(env, ['ELECTRON_RUN_AS_NODE', 'BUN_BE_BUN', 'BUN_OPTIONS'])
  env.BUN_OPTIONS = '--smol'
  const child = spawnProcess({
    program,
    args: buildOrcaInternalChildArgs('wsl-transcript-fs-process-entry'),
    cwd: dirname(program),
    env,
    serialization,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  })
  if (serialization === 'json') {
    markStructuredJsonWslTranscriptFsChild(child)
  }
  return child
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

export function forkWslTranscriptFsProcess(launch: WslTranscriptFsLaunch): ChildProcess {
  if (typeof launch !== 'string') {
    return forkAotProcess(launch)
  }
  return fork(launch, [], {
    env: wslTranscriptFsProcessForkEnv(),
    execArgv: [],
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    ...(process.platform === 'win32' ? { windowsHide: true } : {})
  })
}
