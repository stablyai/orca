import {
  access,
  constants,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import type {
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import type { configureRemoteServerUpdater } from '../../runtime/hosts/management/remote-server-updater'
import type { OrcadShutdownTrigger } from '../host-lifecycle/orcad-lifecycle'
import type { downloadAndExtractOrcadRelease } from './orcad-release-archive'
import type {
  gcStandaloneOrcadSlots,
  stageAndPreflightOrcadRelease
} from './orcad-remote-updater-staging'
import {
  ORCAD_REMOTE_DIRNAME,
  ORCAD_SUPERVISOR_READY_MESSAGE_TYPE,
  ORCAD_TARBALL_CORE_ARTIFACTS,
  orcadPendingActivationPath,
  orcadUpdateNoticePath,
  parseOrcadServerTarballVersionFile,
  parseOrcadUpdateFailureNotice,
  type OrcadPendingActivationIntent
} from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { ORCAD_ACTIVATION_FILENAME } from '../../managed-server/activation/orcad-activation-record'
import { ORCAD_INSTALL_MODEL } from '../../managed-server/install/remote-install-model'
import {
  ORCAD_ACTIVATION_TRANSACTION_DIRNAME,
  ORCAD_ACTIVATION_TRANSACTION_FILENAME
} from '../../managed-server/activation/orcad-activation-transaction'
import type { LinuxServerArch, resolveOrcadReleaseTarget } from './orcad-release-source'

export type OrcadRemoteUpdaterSetupOptions = {
  userDataPath: string
  installRoot: string
  supervised: boolean
  managedActivationRoot: boolean
  appImagePath: boolean
  getShutdownTrigger: () => OrcadShutdownTrigger | null
  platform?: NodeJS.Platform
  arch?: string
  getAppVersion?: () => string
  resolveRelease?: typeof resolveOrcadReleaseTarget
  downloadRelease?: typeof downloadAndExtractOrcadRelease
  stageRelease?: typeof stageAndPreflightOrcadRelease
  gcUnpinnedSlots?: typeof gcStandaloneOrcadSlots
  isSlotComplete?: (remoteDir: string) => Promise<boolean>
  collectTerminalCensus?: () => Promise<OrcadTerminalCensus>
}

export function asLinuxServerArch(platform: NodeJS.Platform, arch: string): LinuxServerArch | null {
  if (platform !== 'linux') {
    return null
  }
  return arch === 'x64' || arch === 'arm64' ? arch : null
}

export async function probeOrcadRemoteStoreWritable(userDataPath: string): Promise<boolean> {
  let candidate = resolve(join(userDataPath, ORCAD_REMOTE_DIRNAME))
  for (;;) {
    try {
      await access(candidate, constants.W_OK)
      return true
    } catch (error) {
      if (
        typeof error !== 'object' ||
        error === null ||
        !('code' in error) ||
        error.code !== 'ENOENT'
      ) {
        return false
      }
      const parent = dirname(candidate)
      if (parent === candidate) {
        return false
      }
      candidate = parent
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

export const ORCAD_STAGING_DIR_PREFIX = '.staging-'

export async function cleanupStaleOrcadStagingDirs(
  userDataPath: string,
  keepDirName?: string
): Promise<void> {
  const remoteRoot = join(userDataPath, ORCAD_REMOTE_DIRNAME)
  let entries
  try {
    entries = await readdir(remoteRoot, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      !entry.name.startsWith(ORCAD_STAGING_DIR_PREFIX) ||
      (keepDirName && entry.name === keepDirName)
    ) {
      continue
    }
    await rm(join(remoteRoot, entry.name), { recursive: true, force: true }).catch(() => undefined)
  }
}

export function createManualOrcadUpdaterController(getAppVersion: () => string): {
  advertisesCapability: false
  support: RemoteServerUpdateSupport
  adapter: Parameters<typeof configureRemoteServerUpdater>[0]
} {
  const support: RemoteServerUpdateSupport = {
    installMode: 'unsupported-headless-serve',
    automatic: false,
    reason: 'manual-service-update-required'
  }
  const rejectManual = (): never => {
    throw new Error('remote_update_manual_required')
  }
  return {
    advertisesCapability: false,
    support,
    adapter: {
      getSnapshot: (runtimeId): RemoteServerUpdaterSnapshot => ({
        appVersion: getAppVersion(),
        runtimeId,
        support,
        status: { state: 'idle' }
      }),
      check: rejectManual,
      download: rejectManual,
      install: rejectManual
    }
  }
}

export const ORCAD_TARBALL_INSTALL_MODEL = {
  ...ORCAD_INSTALL_MODEL,
  requiredArtifacts: () => [...ORCAD_TARBALL_CORE_ARTIFACTS]
}

export function defaultOrcadAppVersion(): string {
  return process.env.ORCA_APP_VERSION ?? process.env.ORCA_VERSION ?? '0.0.0-orcad'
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
