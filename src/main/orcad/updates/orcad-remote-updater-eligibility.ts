// Cheap install facts only: nothing here may import the archive, staging or updater graph.
import { access, constants, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import {
  ORCAD_REMOTE_DIRNAME,
  orcadPendingActivationPath,
  orcadUpdateNoticePath,
  parseOrcadServerTarballManifest,
  type OrcadPendingActivationIntent
} from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import type {
  RemoteServerUpdateInstallOptions,
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { UpdateCheckOptions, UpdateStatus } from '../../../shared/updater/update-status-types'
import { UPDATER_IN_BUILD } from '#shared/updater/updater-build-switch'
import type { listLiveDaemonGenerations } from '../../daemon/launch/daemon-generation-liveness'
import {
  durableWriteTempPath,
  syncDirectory,
  writeFileDurableIfCurrent
} from '../../filesystem/durable-file-write'
import type { OrcadShutdownTrigger } from '../host-lifecycle/orcad-lifecycle'
import type { downloadAndExtractOrcadRelease } from './orcad-release-archive'
import type { LinuxServerArch, resolveOrcadReleaseTarget } from './orcad-release-source'
import type { stageAndPreflightOrcadRelease } from './orcad-remote-updater-staging'
import type { gcStandaloneOrcadSlots } from './orcad-standalone-slot-gc'
import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import {
  setRemoteServerUpdaterUnavailable,
  type RemoteServerUpdateScheduleHost
} from '../../runtime/hosts/management/remote-server-updater'
import { ORCAD_ACTIVATION_FILENAME } from '../../managed-server/activation/orcad-activation-record'
import {
  ORCAD_ACTIVATION_TRANSACTION_DIRNAME,
  ORCAD_ACTIVATION_TRANSACTION_FILENAME
} from '../../managed-server/activation/orcad-activation-transaction'

export function asLinuxServerArch(platform: NodeJS.Platform, arch: string): LinuxServerArch | null {
  if (platform !== 'linux') {
    return null
  }
  // arm64 stays gated off until tested on an arm64 Linux machine.
  return arch === 'x64' ? arch : null
}

/** The slot store may not exist yet; its nearest existing ancestor decides. */
export async function probeOrcadRemoteStoreWritable(
  userDataPath: string,
  signal?: AbortSignal
): Promise<boolean> {
  let candidate = resolve(join(userDataPath, ORCAD_REMOTE_DIRNAME))
  for (;;) {
    signal?.throwIfAborted()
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

/** Every kind but `none` is eligible for supervised updates. */
export type StandaloneOrcadInstallKind =
  | 'node-tarball'
  | 'package-template'
  | 'activated-slot'
  | 'standalone-bun'
  | 'none'

export async function classifyStandaloneOrcadInstall(
  installRoot: string,
  userDataPath: string
): Promise<StandaloneOrcadInstallKind> {
  const parentDir = dirname(resolve(installRoot))
  try {
    const manifest = parseOrcadServerTarballManifest(
      await readFile(join(parentDir, 'VERSION'), 'utf8')
    )
    if (manifest) {
      await stat(join(parentDir, 'bin', 'orca-ide'))
      return manifest.runtime === 'standalone-bun' ? 'standalone-bun' : 'node-tarball'
    }
  } catch {
    // Not a base tarball; it may be a slot this profile activated.
  }
  const remoteRoot = resolve(join(userDataPath, ORCAD_REMOTE_DIRNAME))
  // The server resolves its own install root through links; the data root keeps its configured spelling.
  const real = (path: string): Promise<string> => realpath(path).catch(() => path)
  // The package's serve unpacks its server to <data>/orcad-artifacts/<target>/<build>.
  if (
    (await real(dirname(parentDir))) ===
    (await real(resolve(join(userDataPath, 'orcad-artifacts'))))
  ) {
    return (await stat(join(installRoot, ORCAD_STANDALONE_POSIX_EXECUTABLE)).catch(() => null))
      ? 'standalone-bun'
      : 'package-template'
  }
  if ((await real(parentDir)) !== (await real(remoteRoot))) {
    return 'none'
  }
  // A first cutover boots the candidate before the activation record is committed.
  const markers = [
    join(remoteRoot, ORCAD_ACTIVATION_FILENAME),
    join(remoteRoot, ORCAD_ACTIVATION_TRANSACTION_DIRNAME, ORCAD_ACTIVATION_TRANSACTION_FILENAME)
  ]
  for (const marker of markers) {
    if (await stat(marker).catch(() => null)) {
      return 'activated-slot'
    }
  }
  return 'none'
}

export type OrcadRemoteUpdaterController = {
  getSnapshot: (runtimeId: string) => RemoteServerUpdaterSnapshot
  check: (runtimeId: string, options?: UpdateCheckOptions) => RemoteServerUpdaterSnapshot
  download: (runtimeId: string) => RemoteServerUpdaterSnapshot
  install: (
    runtimeId: string,
    options?: RemoteServerUpdateInstallOptions
  ) => Promise<RemoteServerUpdateInstallResult>
  /** Keeps itself updated from now until close. */
  startSchedule: (host: RemoteServerUpdateScheduleHost) => void
  close: () => Promise<void>
}

export function requireOrcadUpdatePin(version: string | undefined): string {
  const pin = version?.trim()
  if (!pin) {
    throw new Error('remote_update_manual_required')
  }
  return pin
}

export type OrcadRemoteUpdaterSetupOptions = {
  userDataPath: string
  installRoot: string
  arch: LinuxServerArch
  getShutdownTrigger: () => OrcadShutdownTrigger | null
  getAppVersion?: () => string
  resolveRelease?: typeof resolveOrcadReleaseTarget
  downloadRelease?: typeof downloadAndExtractOrcadRelease
  stageRelease?: typeof stageAndPreflightOrcadRelease
  gcUnpinnedSlots?: typeof gcStandaloneOrcadSlots
  isSlotComplete?: (remoteDir: string) => Promise<boolean>
  collectTerminalCensus?: () => Promise<OrcadTerminalCensus>
  listDaemonGenerations?: typeof listLiveDaemonGenerations
  writeIntent?: typeof writePendingOrcadActivationIntent
  fetch?: (input: string, init?: RequestInit) => Promise<Response>
  /** Lets the install reply leave before the stop begins. */
  shutdownDelayMs?: number
}

/**
 * The cheap launch facts an automatic update needs: Linux, a supervisor that performs cutovers,
 * and not a managed slot. Nothing heavier may load unless this passes.
 */
export function orcadRemoteUpdaterLaunchArch(launch: {
  platform: NodeJS.Platform
  arch: string
  supervisorOwned: boolean
  supervised?: boolean
  managed: boolean
}): LinuxServerArch | null {
  return launch.supervisorOwned && !launch.managed
    ? asLinuxServerArch(launch.platform, launch.arch)
    : null
}

/** Startup entry. Loads the updater only for a launch and an install it can serve; every other launch pays two cheap checks at most. */
export async function configureOrcadRemoteUpdaterForLaunch(
  launch: Parameters<typeof orcadRemoteUpdaterLaunchArch>[0],
  options: Pick<
    OrcadRemoteUpdaterSetupOptions,
    'userDataPath' | 'installRoot' | 'getShutdownTrigger'
  >
): Promise<boolean> {
  const markManualStandalone = (): void => {
    if (!launch.managed) {
      if (!UPDATER_IN_BUILD) {
        setRemoteServerUpdaterUnavailable('disabled-by-host-policy')
      } else if (launch.supervisorOwned || launch.supervised) {
        setRemoteServerUpdaterUnavailable('updater-unavailable', { manualOnly: true })
      } else {
        setRemoteServerUpdaterUnavailable('manual-service-update-required')
      }
    }
  }
  const arch = UPDATER_IN_BUILD ? orcadRemoteUpdaterLaunchArch(launch) : null
  if (!arch) {
    markManualStandalone()
    return false
  }
  try {
    const kind = await classifyStandaloneOrcadInstall(options.installRoot, options.userDataPath)
    if (kind === 'none' || !(await probeOrcadRemoteStoreWritable(options.userDataPath))) {
      markManualStandalone()
      return false
    }
    const { configureOrcadRemoteUpdater } = await import('./orcad-remote-updater')
    await configureOrcadRemoteUpdater({ ...options, arch })
    return true
  } catch (error) {
    markManualStandalone()
    throw error
  }
}

export function defaultOrcadAppVersion(): string {
  return process.env.ORCA_APP_VERSION ?? process.env.ORCA_VERSION ?? '0.0.0-orcad'
}

/** Read once at startup: the supervisor's note that the last install failed, for the client still waiting on it. */
export async function readInitialOrcadUpdateStatus(userDataPath: string): Promise<UpdateStatus> {
  try {
    const notice: unknown = JSON.parse(await readFile(orcadUpdateNoticePath(userDataPath), 'utf8'))
    if (
      typeof notice === 'object' &&
      notice !== null &&
      'targetVersion' in notice &&
      typeof notice.targetVersion === 'string' &&
      'message' in notice &&
      typeof notice.message === 'string'
    ) {
      return {
        state: 'error',
        failurePhase: 'install',
        version: notice.targetVersion,
        message: notice.message,
        retryable: true
      }
    }
  } catch {
    // No readable notice: nothing failed that a client is waiting on.
  }
  return { state: 'idle' }
}

/** Every version that failed to install here. A client's check clears the note above, so they are kept
 *  apart: a self-updating server must not restart onto one again. */
export async function rememberFailedOrcadVersion(
  userDataPath: string,
  initial: UpdateStatus
): Promise<ReadonlySet<string>> {
  const path = join(userDataPath, ORCAD_REMOTE_DIRNAME, 'failed-update-versions')
  const saved = await readFile(path, 'utf8').catch(() => '')
  const versions = new Set(saved.split('\n').filter(Boolean))
  if (initial.state === 'error' && initial.version && !versions.has(initial.version)) {
    versions.add(initial.version)
    await writeFile(path, `${[...versions].join('\n')}\n`, { mode: 0o600 }).catch(
      (error: unknown) => {
        console.warn('[orcad] Could not remember the version that failed to install:', error)
      }
    )
  }
  return versions
}

/** Durable before the reply: the supervisor acts on this file once this server has stopped. */
export async function writePendingOrcadActivationIntent(
  userDataPath: string,
  intent: OrcadPendingActivationIntent,
  /** A stop that lands before this resolves must leave no request: the supervisor would restart into the update. */
  signal?: Pick<AbortSignal, 'aborted' | 'throwIfAborted'>
): Promise<void> {
  const target = orcadPendingActivationPath(userDataPath)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const published = await writeFileDurableIfCurrent(
    durableWriteTempPath(target),
    target,
    `${JSON.stringify(intent, null, 2)}\n`,
    () => !signal?.aborted,
    0o600
  )
  // The stop can land after the publish check answered, or during the rename. The request is only
  // read once this server has exited, and the exit waits for this, so withdrawing it here is in time.
  if (published && signal?.aborted) {
    await rm(target, { force: true })
    await syncDirectory(dirname(target))
  }
  signal?.throwIfAborted()
}
