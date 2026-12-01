import { rm } from 'node:fs/promises'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import { ORCAD_TARBALL_CORE_ARTIFACTS } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import {
  assessOrcadLiveDaemonCrossing,
  CURRENT_ORCAD_DAEMON_PROTOCOL,
  describeDaemonProtocols
} from '../../managed-server/activation/orcad-daemon-protocol-crossing'
import { createLocalOrcadHostTransport } from '../../managed-server/install/orcad-local-host-transport'
import { readRemoteOrcadBuildHash } from '../../managed-server/install/orcad-remote-build-hash'
import { installOrcadBundle } from '../../managed-server/install/orcad-remote-install'
import { preflightInstalledOrcad } from '../../managed-server/install/orcad-remote-preflight'
import { ORCAD_INSTALL_MODEL } from '../../managed-server/install/remote-install-model'
import { computeRemoteInstallDir } from '../../managed-server/install/remote-versioned-install'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { downloadAndExtractOrcadRelease } from './orcad-release-archive'
import type { LinuxServerArch, OrcadReleaseTarget } from './orcad-release-source'
import { probeOrcadRemoteStoreWritable } from './orcad-remote-updater-eligibility'

export type StagedOrcadCandidate = {
  fullVersion: string
  appVersion: string
  buildHash: string
  remoteDir: string
}

export async function stageAndPreflightOrcadRelease(options: {
  userDataPath: string
  arch: LinuxServerArch
  host: RemoteHostPlatform
  release: OrcadReleaseTarget
  downloadRelease?: typeof downloadAndExtractOrcadRelease
  onPercent: (percent: number) => void
}): Promise<StagedOrcadCandidate> {
  if (!(await probeOrcadRemoteStoreWritable(options.userDataPath))) {
    throw new Error('Update storage directory is not writable.')
  }
  const serverTarget = options.arch === 'arm64' ? 'linux-arm64-glibc' : 'linux-x64-glibc'
  const downloadRelease = options.downloadRelease ?? downloadAndExtractOrcadRelease
  let stagingDir: string | null = null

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
    const conn = createLocalOrcadHostTransport()
    const remoteDir = computeRemoteInstallDir(
      ORCAD_INSTALL_MODEL,
      options.userDataPath,
      extracted.fullVersion,
      'posix'
    )
    await installOrcadBundle(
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
    const preflight = await preflightInstalledOrcad({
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
    const liveProtocols = preflight.liveDaemonProtocols
    if (liveProtocols && liveProtocols.length > 0) {
      const crossing = assessOrcadLiveDaemonCrossing(
        {
          liveSessions: 1,
          startedSinceActivation: 0,
          inProcessSessions: 0,
          daemonProtocolVersion: liveProtocols[0] ?? null,
          daemonProtocolVersions: liveProtocols
        },
        preflight.daemonProtocol ?? CURRENT_ORCAD_DAEMON_PROTOCOL
      )
      if (crossing.state === 'strands-live-terminals') {
        throw new Error(
          `Update ${options.release.version} cannot attach live terminal daemon (${describeDaemonProtocols(crossing.unattachable)}). Close active terminals and retry.`
        )
      }
    }
    const buildHash = await readRemoteOrcadBuildHash({ conn, host: options.host }, remoteDir)
    return {
      fullVersion: extracted.fullVersion,
      appVersion: extracted.appVersion,
      buildHash,
      remoteDir
    }
  } finally {
    if (stagingDir) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
