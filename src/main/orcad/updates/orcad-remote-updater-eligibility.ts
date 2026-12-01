import { access, constants, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import {
  ORCAD_REMOTE_DIRNAME,
  ORCAD_SUPERVISOR_READY_MESSAGE_TYPE,
  orcadPendingActivationPath,
  orcadUpdateNoticePath,
  parseOrcadServerTarballVersionFile,
  parseOrcadUpdateFailureNotice,
  type OrcadPendingActivationIntent
} from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { ORCAD_ACTIVATION_FILENAME } from '../../managed-server/activation/orcad-activation-record'
import {
  ORCAD_ACTIVATION_TRANSACTION_DIRNAME,
  ORCAD_ACTIVATION_TRANSACTION_FILENAME
} from '../../managed-server/activation/orcad-activation-transaction'
import type { LinuxServerArch } from './orcad-release-source'

export function asLinuxServerArch(platform: NodeJS.Platform, arch: string): LinuxServerArch | null {
  if (platform !== 'linux') {
    return null
  }
  return arch === 'x64' || arch === 'arm64' ? arch : null
}

export async function probeOrcadRemoteStoreWritable(userDataPath: string): Promise<boolean> {
  const remoteDir = join(userDataPath, ORCAD_REMOTE_DIRNAME)
  try {
    await access(remoteDir, constants.W_OK)
    return true
  } catch {
    try {
      await access(userDataPath, constants.W_OK)
      return true
    } catch {
      return false
    }
  }
}

export async function detectStandaloneOrcadInstall(
  installRoot: string,
  userDataPath: string
): Promise<boolean> {
  const parentDir = dirname(resolve(installRoot))
  try {
    const versionRaw = await readFile(join(parentDir, 'VERSION'), 'utf8')
    if (parseOrcadServerTarballVersionFile(versionRaw)) {
      await stat(join(parentDir, 'bin', 'orca-ide'))
      return true
    }
  } catch {
    // Not a base tarball install; check if running from an activated slot under userDataPath.
  }
  const remoteRoot = resolve(join(userDataPath, ORCAD_REMOTE_DIRNAME))
  if (parentDir !== remoteRoot) {
    return false
  }
  const markers = [
    join(remoteRoot, ORCAD_ACTIVATION_FILENAME),
    join(remoteRoot, ORCAD_ACTIVATION_TRANSACTION_DIRNAME, ORCAD_ACTIVATION_TRANSACTION_FILENAME)
  ]
  for (const marker of markers) {
    try {
      await stat(marker)
      return true
    } catch {
      // Check next marker: first cutover boots candidate before orcad-active.json is committed.
    }
  }
  return false
}

export async function readInitialFailureStatus(userDataPath: string): Promise<UpdateStatus> {
  try {
    const raw = await readFile(orcadUpdateNoticePath(userDataPath), 'utf8')
    const notice = parseOrcadUpdateFailureNotice(raw)
    if (notice) {
      return {
        state: 'error',
        failurePhase: 'install',
        version: notice.targetVersion,
        message: notice.message,
        retryable: true
      }
    }
  } catch {
    // Absent or unreadable notice leaves updater idle.
  }
  return { state: 'idle' }
}

export async function writePendingActivationIntent(
  userDataPath: string,
  intent: OrcadPendingActivationIntent
): Promise<void> {
  const targetPath = orcadPendingActivationPath(userDataPath)
  const tempPath = `${targetPath}.${process.pid}.tmp`
  await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 })
  await writeFile(tempPath, `${JSON.stringify(intent, null, 2)}\n`, { mode: 0o600 })
  await rename(tempPath, targetPath)
}

export function notifySupervisorOrcadReady(readiness: unknown): void {
  if (!process.connected || typeof process.send !== 'function') {
    return
  }
  try {
    process.send({ type: ORCAD_SUPERVISOR_READY_MESSAGE_TYPE, readiness })
  } catch {
    // Supervisor may have disconnected during shutdown.
  }
}
