import { readFile, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import { ORCAD_NODE_RUNTIME_MARKER_FILENAME } from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import {
  ORCAD_REMOTE_DIRNAME,
  ORCAD_TARBALL_CORE_ARTIFACTS
} from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { daemonRuntimeDirFor } from '../../daemon/endpoint/publication/daemon-runtime-dir'
import { readOrcadActivationRecord } from '../../managed-server/activation/orcad-activation-record-store'
import {
  assessOrcadLiveDaemonCrossing,
  describeDaemonProtocols,
  type OrcadDaemonProtocolFacts
} from '../../managed-server/activation/orcad-daemon-protocol-crossing'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import { createLocalOrcadHostTransport } from '../../managed-server/install/orcad-local-host-transport'
import { readRemoteOrcadBuildHash } from '../../managed-server/install/orcad-remote-build-hash'
import { gcOldOrcadVersions } from '../../managed-server/install/orcad-remote-gc'
import { installOrcadBundle } from '../../managed-server/install/orcad-remote-install'
import { preflightInstalledOrcad } from '../../managed-server/install/orcad-remote-preflight'
import {
  ORCAD_INSTALL_MODEL,
  remoteInstallVersionDirRegex
} from '../../managed-server/install/remote-install-model'
import { gcRemoteNodeRuntimeStore } from '../../managed-server/install/remote-node-runtime-store-gc'
import { computeRemoteInstallDir } from '../../managed-server/install/remote-versioned-install'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { collectOrcadTerminalCensus } from '../diagnostics/orcad-terminal-census'
import { downloadAndExtractOrcadRelease } from './orcad-release-archive'
import type { LinuxServerArch, OrcadReleaseTarget } from './orcad-release-source'
import { probeOrcadRemoteStoreWritable } from './orcad-remote-updater-eligibility'

export type StagedOrcadCandidate = {
  fullVersion: string
  appVersion: string
  buildHash: string
  remoteDir: string
  daemonProtocol: OrcadDaemonProtocolFacts | null
  liveDaemonProtocols?: readonly number[] | null
}

export async function assertOrcadTerminalRestartSafe(options: {
  targetVersion: string
  candidateDaemonProtocol: OrcadDaemonProtocolFacts | null
  hostDaemonProtocols?: readonly number[] | null
  collectTerminalCensus?: () => Promise<OrcadTerminalCensus>
}): Promise<void> {
  const collectCensus = options.collectTerminalCensus ?? (() => collectOrcadTerminalCensus(0))
  const census = await collectCensus()
  const inProcess = census.inProcessSessions ?? 0
  if (inProcess > 0) {
    throw new Error(
      `${inProcess} terminal${inProcess === 1 ? ' runs' : 's run'} inside the orcad process ` +
        'itself because its terminal daemon is degraded or not running. Any restart ends ' +
        `${inProcess === 1 ? 'it' : 'them'}. Close ${inProcess === 1 ? 'it' : 'them'}, then update.`
    )
  }
  const noDaemonStarted =
    census.liveSessions === null &&
    census.inProcessSessions === 0 &&
    Array.isArray(options.hostDaemonProtocols) &&
    options.hostDaemonProtocols.length === 0
  if (noDaemonStarted || census.liveSessions === 0) {
    return
  }
  if (!options.candidateDaemonProtocol) {
    throw new Error(
      `Cannot verify whether active terminal sessions would survive updating to ${options.targetVersion}. Retry once the terminal daemon is healthy or after closing active terminals.`
    )
  }
  const crossing = assessOrcadLiveDaemonCrossing(
    census,
    options.candidateDaemonProtocol,
    options.hostDaemonProtocols ?? undefined
  )
  if (crossing.state === 'strands-live-terminals') {
    throw new Error(
      `Update ${options.targetVersion} cannot attach live terminal daemon (${describeDaemonProtocols(crossing.unattachable)}). Close active terminals and retry.`
    )
  }
  if (crossing.state === 'unverifiable') {
    throw new Error(
      `Cannot verify whether active terminal sessions would survive updating to ${options.targetVersion}. Retry once the terminal daemon is healthy or after closing active terminals.`
    )
  }
}

function slotVersionFromDir(
  dirPath: string | null | undefined,
  userDataPath: string
): string | null {
  if (!dirPath) {
    return null
  }
  const remoteRoot = resolve(join(userDataPath, ORCAD_REMOTE_DIRNAME))
  const resolved = resolve(dirPath)
  if (dirname(resolved) !== remoteRoot) {
    return null
  }
  const match = remoteInstallVersionDirRegex(ORCAD_INSTALL_MODEL).exec(basename(resolved))
  return match?.[1] ?? null
}

async function readSlotRuntimePins(
  userDataPath: string,
  versions: readonly (string | null | undefined)[]
): Promise<string[]> {
  const pins = new Set<string>()
  for (const version of versions) {
    if (!version) {
      continue
    }
    const slotDir = computeRemoteInstallDir(ORCAD_INSTALL_MODEL, userDataPath, version, 'posix')
    try {
      const sha = (await readFile(join(slotDir, ORCAD_NODE_RUNTIME_MARKER_FILENAME), 'utf8')).trim()
      if (/^[a-f0-9]{64}$/.test(sha)) {
        pins.add(sha)
      }
    } catch {
      // Missing slot or marker contributes no pin.
    }
  }
  return [...pins]
}

async function readLiveDaemonEntryPath(userDataPath: string): Promise<string | null> {
  try {
    const raw = await readFile(join(daemonRuntimeDirFor(userDataPath), 'daemon.pid'), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (
      parsed &&
      typeof parsed === 'object' &&
      'entryPath' in parsed &&
      typeof parsed.entryPath === 'string'
    ) {
      return parsed.entryPath
    }
  } catch {
    // Missing or unreadable daemon PID record contributes no pin.
  }
  return null
}

export async function gcStandaloneOrcadSlots(options: {
  userDataPath: string
  host: RemoteHostPlatform
  installRoot: string
  keepSlotDir?: string | null
  conn?: OrcadHostTransport
}): Promise<void> {
  const conn = options.conn ?? createLocalOrcadHostTransport()
  const record = await readOrcadActivationRecord({
    conn,
    host: options.host,
    remoteHome: options.userDataPath
  })
  const daemonEntryPath = await readLiveDaemonEntryPath(options.userDataPath)
  const liveDaemonVersion = daemonEntryPath
    ? slotVersionFromDir(dirname(daemonEntryPath), options.userDataPath)
    : null
  const runningSlotVersion = slotVersionFromDir(options.installRoot, options.userDataPath)
  const keepSlotVersion = slotVersionFromDir(options.keepSlotDir, options.userDataPath)
  const nodeRuntimePins = await readSlotRuntimePins(options.userDataPath, [
    record.active,
    record.previous,
    liveDaemonVersion,
    runningSlotVersion,
    keepSlotVersion
  ])
  await gcOldOrcadVersions({
    conn,
    host: options.host,
    remoteHome: options.userDataPath,
    currentDirAbsPath: options.keepSlotDir ?? options.installRoot,
    record,
    liveDaemonVersion,
    nodeRuntimePins,
    removeIncomplete: true
  })
  // When running from the base tarball with no slots in .orca-remote, sweep unreferenced runtimes.
  if (nodeRuntimePins.length === 0) {
    await gcRemoteNodeRuntimeStore(conn, options.host, options.userDataPath, {
      currentPins: []
    })
  }
}

export async function stageAndPreflightOrcadRelease(options: {
  userDataPath: string
  installRoot: string
  arch: LinuxServerArch
  host: RemoteHostPlatform
  release: OrcadReleaseTarget
  downloadRelease?: typeof downloadAndExtractOrcadRelease
  conn?: OrcadHostTransport
  installBundle?: typeof installOrcadBundle
  preflight?: typeof preflightInstalledOrcad
  readBuildHash?: typeof readRemoteOrcadBuildHash
  collectTerminalCensus?: () => Promise<OrcadTerminalCensus>
  gcUnpinnedSlots?: typeof gcStandaloneOrcadSlots
  onPercent: (percent: number) => void
}): Promise<StagedOrcadCandidate> {
  if (!(await probeOrcadRemoteStoreWritable(options.userDataPath))) {
    throw new Error('Update storage directory is not writable.')
  }
  const serverTarget = options.arch === 'arm64' ? 'linux-arm64-glibc' : 'linux-x64-glibc'
  const downloadRelease = options.downloadRelease ?? downloadAndExtractOrcadRelease
  const installBundle = options.installBundle ?? installOrcadBundle
  const preflightSlot = options.preflight ?? preflightInstalledOrcad
  const readBuildHash = options.readBuildHash ?? readRemoteOrcadBuildHash
  const collectCensus = options.collectTerminalCensus ?? (() => collectOrcadTerminalCensus(0))
  const gcSlots = options.gcUnpinnedSlots ?? gcStandaloneOrcadSlots
  const conn = options.conn ?? createLocalOrcadHostTransport()
  let stagingDir: string | null = null
  let installedSlotDir: string | null = null

  try {
    const extracted = await downloadRelease({
      userDataPath: options.userDataPath,
      release: options.release,
      onProgress: (percent) => options.onPercent(Math.min(90, percent))
    })
    stagingDir = extracted.stagingDir
    if (compareAppVersions(extracted.appVersion, options.release.version) !== 0) {
      throw new Error(
        `Downloaded archive version (${extracted.appVersion}) does not match requested release (${options.release.version}).`
      )
    }
    options.onPercent(92)
    const remoteDir = computeRemoteInstallDir(
      ORCAD_INSTALL_MODEL,
      options.userDataPath,
      extracted.fullVersion,
      'posix'
    )
    installedSlotDir = remoteDir
    await installBundle(
      {
        conn,
        host: options.host,
        localOrcadDir: extracted.orcadDir,
        target: serverTarget,
        nodeRuntimeArchive: () => Promise.reject(new Error('Bundled Node runtime required.')),
        bundledNodeExecutablePath: extracted.bundledNodeExecutablePath,
        expectedNodeSha256: extracted.nodeSha256,
        expectedNodeVersion: extracted.nodeVersion,
        requiredArtifacts: ORCAD_TARBALL_CORE_ARTIFACTS,
        skipExecutableChmod: true
      },
      extracted.fullVersion,
      remoteDir
    )
    options.onPercent(96)
    const preflight = await preflightSlot({
      conn,
      host: options.host,
      remoteInstallDir: remoteDir,
      probeDaemonsUnder: options.userDataPath,
      fullVersion: extracted.fullVersion,
      expectedRuntimeIdentity: {
        runtime: 'node',
        runtimeVersion: extracted.nodeVersion
      }
    })
    const candidateDaemonProtocol = preflight.daemonProtocol ?? null
    await assertOrcadTerminalRestartSafe({
      targetVersion: options.release.version,
      candidateDaemonProtocol,
      hostDaemonProtocols: preflight.liveDaemonProtocols,
      collectTerminalCensus: collectCensus
    })
    const buildHash = await readBuildHash({ conn, host: options.host }, remoteDir)
    return {
      fullVersion: extracted.fullVersion,
      appVersion: extracted.appVersion,
      buildHash,
      remoteDir,
      daemonProtocol: candidateDaemonProtocol,
      liveDaemonProtocols: preflight.liveDaemonProtocols
    }
  } catch (error) {
    if (installedSlotDir) {
      await gcSlots({
        userDataPath: options.userDataPath,
        host: options.host,
        installRoot: options.installRoot,
        keepSlotDir: null,
        conn
      }).catch(() => undefined)
    }
    throw error
  } finally {
    if (stagingDir) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
