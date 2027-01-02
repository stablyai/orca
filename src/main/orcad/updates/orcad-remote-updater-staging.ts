import { rm } from 'node:fs/promises'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import { errorMessage } from '#shared/errors/error-message'
import type { OrcadTerminalCensus } from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { orcadCandidateAwaitsCommit } from '#shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { withOrcadActivationLock } from '../../managed-server/activation/orcad-activation-lock'
import { readOrcadActivationRecordStrict } from '../../managed-server/activation/orcad-activation-record-store'
import type { OrcadDaemonProtocolFacts } from '../../managed-server/activation/orcad-daemon-protocol-crossing'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import { readRemoteOrcadBuildHash } from '../../managed-server/install/orcad-remote-build-hash'
import { installOrcadBundle } from '../../managed-server/install/orcad-remote-install'
import {
  OrcadPreflightUnansweredError,
  preflightInstalledOrcad
} from '../../managed-server/install/launch/orcad-remote-preflight'
import { ORCAD_INSTALL_MODEL } from '../../managed-server/install/remote-install-model'
import { computeRemoteInstallDir } from '../../managed-server/install/remote-versioned-install'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  mayRunOrcadOnBun,
  orcadRuntimePairOf
} from '#shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import {
  noteOrcadBunFailure,
  readOrcadRuntimeFallbackState,
  recordOrcadRuntimePair
} from '../../managed-server/activation/orcad-runtime-fallback-store'
import { downloadAndExtractOrcadRelease, type ExtractedNodeOrcad } from './orcad-release-archive'
import {
  installedOrcadRuntime,
  orcadCoreArtifacts,
  orcadReleaseRuntimeIdentity
} from './orcad-release-runtime'
import {
  orcadLinuxServerAssetName,
  type LinuxServerArch,
  type OrcadReleaseTarget
} from './orcad-release-source'
import { probeOrcadRemoteStoreWritable } from './orcad-remote-updater-eligibility'
import { assertOrcadTerminalRestartSafe } from './orcad-terminal-restart-safety'
import { cancellableTransport, gcStandaloneOrcadSlots } from './orcad-standalone-slot-gc'

export type StagedOrcadCandidate = {
  fullVersion: string
  appVersion: string
  buildHash: string
  remoteDir: string
  daemonProtocol: OrcadDaemonProtocolFacts | null
  liveDaemonProtocols?: readonly number[] | null
}

export async function stageAndPreflightOrcadRelease(options: {
  userDataPath: string
  installRoot: string
  arch: LinuxServerArch
  host: RemoteHostPlatform
  release: OrcadReleaseTarget
  /** Cancels download, install, preflight and cleanup work; owned locks are still released. */
  signal?: AbortSignal
  downloadRelease?: typeof downloadAndExtractOrcadRelease
  conn?: OrcadHostTransport
  installBundle?: typeof installOrcadBundle
  preflight?: typeof preflightInstalledOrcad
  readBuildHash?: typeof readRemoteOrcadBuildHash
  collectTerminalCensus?: () => Promise<OrcadTerminalCensus>
  gcUnpinnedSlots?: typeof gcStandaloneOrcadSlots
  onPercent: (percent: number) => void
}): Promise<StagedOrcadCandidate> {
  const { signal } = options
  if (!(await probeOrcadRemoteStoreWritable(options.userDataPath, signal))) {
    throw new Error('Update storage directory is not writable.')
  }
  const serverTarget = options.arch === 'arm64' ? 'linux-arm64-glibc' : 'linux-x64-glibc'
  const expectedAssetName = orcadLinuxServerAssetName(options.arch)
  if (options.release.assetName !== expectedAssetName) {
    throw new Error(
      `Release archive ${options.release.assetName} does not match host architecture (${expectedAssetName}).`
    )
  }
  const downloadRelease = options.downloadRelease ?? downloadAndExtractOrcadRelease
  const installBundle = options.installBundle ?? installOrcadBundle
  const preflightSlot = options.preflight ?? preflightInstalledOrcad
  const readBuildHash = options.readBuildHash ?? readRemoteOrcadBuildHash
  const gcSlots = options.gcUnpinnedSlots ?? gcStandaloneOrcadSlots
  const conn = cancellableTransport(options.conn, signal)
  let stagingDir: string | null = null
  let installedSlotDir: string | null = null

  try {
    const extracted = await downloadRelease({
      userDataPath: options.userDataPath,
      release: options.release,
      signal,
      onProgress: (percent) => options.onPercent(Math.min(90, percent))
    })
    stagingDir = extracted.stagingDir
    if (compareAppVersions(extracted.appVersion, options.release.version) !== 0) {
      throw new Error(
        `Downloaded archive version (${extracted.appVersion}) does not match requested release (${options.release.version}).`
      )
    }
    if (extracted.runtime !== installedOrcadRuntime()) {
      throw new Error(
        `Update ${options.release.version} cannot be applied automatically because that release uses a different server runtime. Update this server manually.`
      )
    }
    options.onPercent(92)
    const target = { conn, host: options.host, remoteHome: options.userDataPath, signal }
    type Build = ExtractedNodeOrcad | Exclude<typeof extracted, { runtime: 'node' }>
    const slotDirOf = (build: Build): string =>
      computeRemoteInstallDir(ORCAD_INSTALL_MODEL, options.userDataPath, build.fullVersion, 'posix')
    const install = async (build: Build): Promise<void> => {
      installedSlotDir = slotDirOf(build)
      await installBundle(
        {
          conn,
          host: options.host,
          localOrcadDir: build.orcadDir,
          target: serverTarget,
          nodeRuntimeArchive: () => Promise.reject(new Error('Bundled Node runtime required.')),
          bundledNodeExecutablePath: build.bundledNodeExecutablePath,
          expectedNodeSha256: build.nodeSha256,
          expectedNodeVersion: build.nodeVersion,
          requiredArtifacts: orcadCoreArtifacts(build.runtime),
          skipExecutableChmod: true,
          signal
        },
        build.fullVersion,
        installedSlotDir
      )
    }
    const qualify = (build: Build): ReturnType<typeof preflightInstalledOrcad> =>
      preflightSlot({
        conn,
        host: options.host,
        remoteInstallDir: slotDirOf(build),
        probeDaemonsUnder: options.userDataPath,
        fullVersion: build.fullVersion,
        expectedRuntimeIdentity: orcadReleaseRuntimeIdentity(build),
        recordStartupQualification: true,
        signal
      })
    const underFence = <T>(run: () => Promise<T>): Promise<T | null> =>
      withOrcadActivationLock<T | null>(target, run, () => null)
    /** Node goes in and proves it loads first, so a Bun build never runs without a way back. */
    const stageBun = async (
      bun: Exclude<typeof extracted, { runtime: 'node' }>
    ): Promise<{ build: Build; preflight: Awaited<ReturnType<typeof qualify>> }> => {
      const { fallback, bunVersion } = bun
      const record = await readOrcadActivationRecordStrict(target)
      const before = await readOrcadRuntimeFallbackState(target)
      if (!fallback || !bunVersion) {
        // A server first installed from a Bun download never had a Node partner to lose.
        if (before && !orcadRuntimePairOf(before, record.active)) {
          await install(bun)
          return { build: bun, preflight: await qualify(bun) }
        }
        throw new Error(
          `Update ${options.release.version} cannot be applied automatically because that release carries no Node server to fall back to. Update this server manually.`
        )
      }
      await install(fallback)
      const node = { build: fallback, preflight: await qualify(fallback) }
      if (!before || !mayRunOrcadOnBun(before, bunVersion)) {
        return node
      }
      await install(bun)
      const pair = { bun: bun.fullVersion, node: fallback.fullVersion, bunRuntime: bunVersion }
      const paired = await underFence(() => recordOrcadRuntimePair(target, pair))
      if (paired === null) {
        throw new Error('Another update or recovery is running on this server. Try again.')
      }
      if (!paired) {
        return node
      }
      try {
        return { build: bun, preflight: await qualify(bun) }
      } catch (error) {
        signal?.throwIfAborted()
        // No answer proves nothing about this Bun, so only this update goes to Node.
        if (!(error instanceof OrcadPreflightUnansweredError)) {
          const reason = `It failed its load check: ${errorMessage(error)}`
          await underFence(() =>
            noteOrcadBunFailure(target, bun.fullVersion, { kind: 'conclusive', reason }, () => {})
          )
        }
        return node
      }
    }
    let staged: { build: Build; preflight: Awaited<ReturnType<typeof qualify>> }
    if (extracted.runtime === 'node') {
      await install(extracted)
      options.onPercent(96)
      staged = { build: extracted, preflight: await qualify(extracted) }
    } else {
      staged = await stageBun(extracted)
    }
    const { build, preflight } = staged
    const remoteDir = slotDirOf(build)
    // Refused here, while the incumbent still serves: this build would not wait for the cutover's commit.
    if (!orcadCandidateAwaitsCommit(preflight.candidateCommit)) {
      throw new Error(
        `Update ${options.release.version} cannot be applied automatically because that release does not support supervised updates. Update this server manually.`
      )
    }
    const candidateDaemonProtocol = preflight.daemonProtocol ?? null
    await assertOrcadTerminalRestartSafe({
      targetVersion: options.release.version,
      candidateDaemonProtocol,
      hostDaemonProtocols: preflight.liveDaemonProtocols,
      collectTerminalCensus: options.collectTerminalCensus,
      signal
    })
    const buildHash = await readBuildHash({ conn, host: options.host, signal }, remoteDir)
    signal?.throwIfAborted()
    return {
      fullVersion: build.fullVersion,
      appVersion: extracted.appVersion,
      buildHash,
      remoteDir,
      daemonProtocol: candidateDaemonProtocol,
      liveDaemonProtocols: preflight.liveDaemonProtocols
    }
  } catch (error) {
    if (installedSlotDir) {
      // The refused slot is unpinned here; a cancelled pass does nothing and a later one collects it.
      await gcSlots({
        userDataPath: options.userDataPath,
        host: options.host,
        installRoot: options.installRoot,
        conn,
        signal
      }).catch(() => undefined)
    }
    throw error
  } finally {
    if (stagingDir) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
