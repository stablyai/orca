import { access, constants, readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../../shared/app-lifecycle/identity/app-version'
import {
  ORCAD_CLI_ENTRY_FILENAME,
  ORCAD_NODE_RUNTIME_DIR_PREFIX,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE,
  ORCAD_RUNTIMES_DIRNAME,
  ORCAD_SERVER_ENTRY_FILENAME
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import type { ServeRuntimeSelection } from '../../../../shared/remote-runtime/serve-supervisor/orcad-local-serve-selection'
import {
  ORCAD_REMOTE_DIRNAME,
  ORCAD_TARBALL_CORE_ARTIFACTS,
  parseOrcadServerTarballVersionFile,
  type OrcadServerTarballVersionInfo
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { readOrcadActivationRecord } from '../../../../main/managed-server/activation/orcad-activation-record-store'
import { recoverInterruptedOrcadActivation } from '../../../../main/managed-server/activation/orcad-activation-recovery'
import type { OrcadSlotIdentity } from '../../../../main/managed-server/activation/orcad-recovery-slot'
import type { OrcadHostTransport } from '../../../../main/managed-server/install/orcad-host-transport'
import { createLocalOrcadHostTransport } from '../../../../main/managed-server/install/orcad-local-host-transport'
import { readRemoteOrcadBuildHash } from '../../../../main/managed-server/install/orcad-remote-build-hash'
import { ORCAD_INSTALL_MODEL } from '../../../../main/managed-server/install/remote-install-model'
import {
  computeRemoteInstallDir,
  isRemoteInstallComplete
} from '../../../../main/managed-server/install/remote-versioned-install'
import {
  getRemoteHostPlatform,
  type RemoteHostPlatform
} from '../../../../main/ssh/remote-host/ssh-remote-platform'
import {
  execveThisProcess,
  SERVE_SUPERVISOR_APP_ROOT_ENV
} from '../supervision/serve-supervisor-relocation'

const SHA256_PATTERN = /^[a-f0-9]{64}$/

export type ResolvedActiveOrcadSlot = Extract<ServeRuntimeSelection, { kind: 'orcad' }> & {
  slotDir: string
  nodeSha256: string
  appVersion: string
}

export async function readBaseTarballVersion(
  appRoot: string
): Promise<OrcadServerTarballVersionInfo | null> {
  try {
    const [raw] = await Promise.all([
      readFile(join(appRoot, 'VERSION'), 'utf8'),
      stat(join(appRoot, 'bin', 'orca-ide'))
    ])
    return parseOrcadServerTarballVersionFile(raw)
  } catch {
    return null
  }
}

export async function resolveOrcadSlotNodeRuntime(
  userDataPath: string,
  slotDir: string
): Promise<{ runtime: string; nodeSha256: string } | null> {
  try {
    const nodeSha256 = (
      await readFile(join(slotDir, ORCAD_NODE_RUNTIME_MARKER_FILENAME), 'utf8')
    ).trim()
    if (!SHA256_PATTERN.test(nodeSha256)) {
      return null
    }
    const runtime = join(
      userDataPath,
      ORCAD_REMOTE_DIRNAME,
      ORCAD_RUNTIMES_DIRNAME,
      `${ORCAD_NODE_RUNTIME_DIR_PREFIX}${nodeSha256}`,
      ...ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE.split('/')
    )
    await access(runtime, constants.X_OK)
    return { runtime, nodeSha256 }
  } catch {
    return null
  }
}

export async function resolveBaseTarballIncumbent(
  appRoot: string,
  baseVersion: OrcadServerTarballVersionInfo,
  conn: OrcadHostTransport,
  host: RemoteHostPlatform
): Promise<OrcadSlotIdentity | null> {
  const remoteDir = join(appRoot, 'orcad')
  try {
    const buildHash = await readRemoteOrcadBuildHash({ conn, host }, remoteDir)
    return { version: baseVersion.orcadVersion, remoteDir, buildHash }
  } catch {
    return null
  }
}

export async function resolveSupervisedOrcadSlot(options: {
  appRoot: string
  userDataPath: string
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  log?: (line: string) => void
}): Promise<ResolvedActiveOrcadSlot | null> {
  const baseVersion = await readBaseTarballVersion(options.appRoot)
  if (!baseVersion) {
    return null
  }
  const record = await readOrcadActivationRecord({
    conn: options.conn,
    host: options.host,
    remoteHome: options.userDataPath
  })
  if (!record.active) {
    return null
  }
  // A manually replaced newer base tarball wins over an older userData slot.
  if (
    record.activeAppVersion &&
    isValidAppVersion(record.activeAppVersion) &&
    isValidAppVersion(baseVersion.appVersion) &&
    compareAppVersions(record.activeAppVersion, baseVersion.appVersion) < 0
  ) {
    options.log?.(
      `[serve] Base tarball ${baseVersion.appVersion} is newer than active slot ${record.activeAppVersion}; booting base tarball.`
    )
    return null
  }
  const slotDir = computeRemoteInstallDir(
    ORCAD_INSTALL_MODEL,
    options.userDataPath,
    record.active,
    'posix'
  )
  const tarballModel = {
    ...ORCAD_INSTALL_MODEL,
    requiredArtifacts: () => [...ORCAD_TARBALL_CORE_ARTIFACTS]
  }
  const [complete, runtimeInfo] = await Promise.all([
    isRemoteInstallComplete(options.conn, tarballModel, slotDir, options.host),
    resolveOrcadSlotNodeRuntime(options.userDataPath, slotDir)
  ])
  if (!complete || !runtimeInfo) {
    options.log?.(
      `[serve] Active orcad slot ${record.active} is incomplete; falling back to base tarball.`
    )
    return null
  }
  return {
    kind: 'orcad',
    runtime: runtimeInfo.runtime,
    entry: join(slotDir, ORCAD_SERVER_ENTRY_FILENAME),
    version: record.active,
    slotDir,
    nodeSha256: runtimeInfo.nodeSha256,
    appVersion: record.activeAppVersion ?? baseVersion.appVersion
  }
}

export async function reexecSupervisorForActiveSlot(options: {
  activeSlot: ResolvedActiveOrcadSlot
  baseAppRoot: string
  argv?: readonly string[]
  env?: NodeJS.ProcessEnv
  execve?: (file: string, args: string[], env: NodeJS.ProcessEnv) => void
  log?: (line: string) => void
}): Promise<boolean> {
  const argv = options.argv ?? process.argv
  const env = options.env ?? process.env
  const execve = options.execve ?? execveThisProcess
  const slotCliEntry = join(options.activeSlot.slotDir, ORCAD_CLI_ENTRY_FILENAME)
  if (argv[1] && resolve(argv[1]) === resolve(slotCliEntry)) {
    return false
  }
  try {
    await Promise.all([access(options.activeSlot.runtime, constants.X_OK), stat(slotCliEntry)])
  } catch {
    return false
  }
  const nextEnv: NodeJS.ProcessEnv = {
    ...env,
    ELECTRON_RUN_AS_NODE: '1',
    [SERVE_SUPERVISOR_APP_ROOT_ENV]: options.baseAppRoot
  }
  try {
    execve(
      options.activeSlot.runtime,
      [options.activeSlot.runtime, slotCliEntry, ...argv.slice(2)],
      nextEnv
    )
    return true
  } catch (error) {
    options.log?.(
      `[serve] Could not re-exec supervisor into active slot ${options.activeSlot.version}: ${error instanceof Error ? error.message : String(error)}`
    )
    return false
  }
}

export async function recoverInterruptedSupervisorActivation(options: {
  appRoot: string
  userDataPath: string
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  log?: (line: string) => void
}): Promise<'ready' | 'pending' | 'fenced'> {
  const baseVersion = await readBaseTarballVersion(options.appRoot)
  if (!baseVersion) {
    return 'ready'
  }
  const fallbackIncumbent = await resolveBaseTarballIncumbent(
    options.appRoot,
    baseVersion,
    options.conn,
    options.host
  )
  const recovery = await recoverInterruptedOrcadActivation({
    conn: options.conn,
    host: options.host,
    remoteHome: options.userDataPath,
    userDataDir: options.userDataPath,
    nodePath: process.execPath,
    bindHost: '127.0.0.1',
    port: 0,
    skipIncumbentLaunch: true,
    fallbackIncumbent
  })
  if (recovery.outcome === 'none') {
    return 'ready'
  }
  if (recovery.outcome === 'recovered') {
    options.log?.(
      `[serve] Reconciled interrupted orcad activation (${recovery.resolution}, active=${recovery.activeVersion ?? 'base-tarball'}).`
    )
    return 'ready'
  }
  if (recovery.outcome === 'pending') {
    options.log?.(
      `[serve] Interrupted orcad activation recovery pending (${recovery.code}): ${recovery.reason}`
    )
    return 'pending'
  }
  options.log?.(
    `[serve] Cannot start orcad: interrupted activation requires recovery (${recovery.code}): ${recovery.reason}`
  )
  return 'fenced'
}

export async function resolveSupervisedOrcadRuntimeSelection(
  appRoot: string,
  userDataPath: string,
  supervise: boolean
): Promise<ResolvedActiveOrcadSlot | null> {
  if (!supervise || process.platform !== 'linux') {
    return null
  }
  if (process.arch !== 'x64' && process.arch !== 'arm64') {
    return null
  }
  return resolveSupervisedOrcadSlot({
    appRoot,
    userDataPath,
    conn: createLocalOrcadHostTransport(),
    host: getRemoteHostPlatform(process.arch === 'arm64' ? 'linux-arm64' : 'linux-x64'),
    log: (line) => process.stderr.write(`${line}\n`)
  }).catch(() => null)
}
