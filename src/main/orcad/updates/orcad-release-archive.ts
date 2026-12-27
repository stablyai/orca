import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import {
  ORCAD_NODE_RUNTIME_DIR_PREFIX,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE,
  ORCAD_RUNTIMES_DIRNAME,
  ORCAD_VERSION_FILENAME
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import {
  ORCAD_REMOTE_DIRNAME,
  parseOrcadServerTarballManifest
} from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import {
  fetchWithVerifiedRedirects,
  orcadLinuxServerAssetName,
  resolveOrcadReleaseBaseUrl,
  type OrcadReleaseTarget
} from './orcad-release-source'
import { streamAndHashDownload } from './orcad-release-stream'
import { extractVerifiedOrcadTar } from './orcad-release-tar'

const ORCAD_STAGING_DIR_PREFIX = '.staging-'
const MAX_VERSION_FILE_BYTES = 4 * 1024
const SHA256_PATTERN = /^[a-f0-9]{64}$/
const FULL_VERSION_PATTERN = /^\d+\.\d+\.\d+\+[a-f0-9]{12}$/

/** Where a Bun release keeps the Node server of the same version. */
export const ORCAD_RELEASE_FALLBACK_DIRNAME = 'orcad-node'

export type ExtractedNodeOrcad = {
  runtime: 'node'
  orcadDir: string
  fullVersion: string
  nodeVersion: string
  nodeSha256: string
  bundledNodeExecutablePath: string
}

export type ExtractedOrcadRelease =
  | (ExtractedNodeOrcad & { stagingDir: string; topDir: string; appVersion: string })
  | {
      runtime: 'standalone-bun'
      stagingDir: string
      topDir: string
      orcadDir: string
      appVersion: string
      fullVersion: string
      bunVersion?: string
      fallback?: ExtractedNodeOrcad
      nodeVersion?: undefined
      nodeSha256?: undefined
      bundledNodeExecutablePath?: undefined
    }

// Run under the profile's updater owner, before it hands out any scratch paths.
export async function cleanupStaleOrcadStagingDirs(
  userDataPath: string,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted()
  const remoteRoot = join(userDataPath, ORCAD_REMOTE_DIRNAME)
  const entries = await readdir(remoteRoot, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    signal?.throwIfAborted()
    if (entry.isDirectory() && entry.name.startsWith(ORCAD_STAGING_DIR_PREFIX)) {
      await rm(join(remoteRoot, entry.name), { recursive: true, force: true }).catch(
        () => undefined
      )
    }
  }
  signal?.throwIfAborted()
}

async function readReleaseMarker(path: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  const info = await stat(path)
  if (!info.isFile() || info.size > MAX_VERSION_FILE_BYTES) {
    throw new Error(`Release archive contains an invalid marker at ${path}.`)
  }
  return readFile(path, { encoding: 'utf8', signal })
}

async function readExtractedNodeOrcad(
  release: { topDir: string; orcadDir: string; fullVersion: string; nodeVersion: string },
  signal: AbortSignal | undefined
): Promise<ExtractedNodeOrcad> {
  const { topDir, orcadDir, fullVersion, nodeVersion } = release
  if (!/^\d+\.\d+\.\d+$/u.test(nodeVersion)) {
    throw new Error('Release archive has incompatible target or Node metadata.')
  }
  const nodeSha256 = (
    await readReleaseMarker(join(orcadDir, ORCAD_NODE_RUNTIME_MARKER_FILENAME), signal)
  ).trim()
  if (!SHA256_PATTERN.test(nodeSha256)) {
    throw new Error('Release archive has an invalid orcad/.runtime-node digest.')
  }
  const bundledNodeExecutablePath = join(
    topDir,
    ORCAD_RUNTIMES_DIRNAME,
    `${ORCAD_NODE_RUNTIME_DIR_PREFIX}${nodeSha256}`,
    ...ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE.split('/')
  )
  const bundledNode = await stat(bundledNodeExecutablePath)
  if (!bundledNode.isFile() || !(bundledNode.mode & 0o111)) {
    throw new Error('Release archive has no executable bundled Node runtime.')
  }
  return {
    runtime: 'node',
    orcadDir,
    fullVersion,
    nodeVersion,
    nodeSha256,
    bundledNodeExecutablePath
  }
}

async function readSlotVersion(orcadDir: string, expected: string, signal?: AbortSignal) {
  const found = (await readReleaseMarker(join(orcadDir, ORCAD_VERSION_FILENAME), signal)).trim()
  if (found !== expected || !FULL_VERSION_PATTERN.test(found)) {
    throw new Error(
      `Release archive orcad/.version (${found}) does not match VERSION (${expected}).`
    )
  }
  return found
}

export async function downloadAndExtractOrcadRelease(options: {
  userDataPath: string
  release: OrcadReleaseTarget
  baseUrlOverride?: string
  onProgress?: (percent: number) => void
  signal?: AbortSignal
  inactivityTimeoutMs?: number
  fetcher?: typeof fetch
}): Promise<ExtractedOrcadRelease> {
  const { fixtureOrigin } = resolveOrcadReleaseBaseUrl(options.baseUrlOverride)
  const { release, signal } = options
  signal?.throwIfAborted()
  const remoteRoot = join(options.userDataPath, ORCAD_REMOTE_DIRNAME)
  await mkdir(remoteRoot, { recursive: true, mode: 0o700 })
  const stagingDir = await mkdtemp(join(remoteRoot, ORCAD_STAGING_DIR_PREFIX))
  const archivePath = join(stagingDir, 'release.tar.gz')
  const extractDir = join(stagingDir, 'extracted')

  const downloadController = new AbortController()
  const combinedSignal = signal
    ? AbortSignal.any([signal, downloadController.signal])
    : downloadController.signal
  try {
    const { response } = await fetchWithVerifiedRedirects(release.tarballUrl, {
      fixtureOrigin,
      signal: combinedSignal,
      headersTimeoutOnly: true,
      fetcher: options.fetcher
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error(`Failed to download ${release.assetName} (HTTP ${response.status}).`)
    }
    const actualSha256 = await streamAndHashDownload(response, archivePath, {
      onProgress: options.onProgress,
      inactivityTimeoutMs: options.inactivityTimeoutMs,
      downloadController,
      signal
    })
    if (actualSha256 !== release.expectedSha256.toLowerCase()) {
      throw new Error(
        `SHA-256 mismatch for ${release.assetName}: expected ${release.expectedSha256}, got ${actualSha256}.`
      )
    }

    signal?.throwIfAborted()
    await mkdir(extractDir, { mode: 0o700 })
    await extractVerifiedOrcadTar(archivePath, join(stagingDir, 'release.tar'), extractDir, signal)

    const entries = await readdir(extractDir, { withFileTypes: true })
    if (entries.length !== 1 || !entries[0].isDirectory()) {
      throw new Error(`Expected one top-level directory in ${release.assetName}.`)
    }
    const topDir = join(extractDir, entries[0].name)
    const versionInfo = parseOrcadServerTarballManifest(
      await readReleaseMarker(join(topDir, 'VERSION'), signal)
    )
    if (
      !versionInfo ||
      !isValidAppVersion(versionInfo.appVersion) ||
      !FULL_VERSION_PATTERN.test(versionInfo.orcadVersion)
    ) {
      throw new Error(`Release archive ${release.assetName} has an invalid VERSION file.`)
    }
    if (
      !isValidAppVersion(release.version) ||
      compareAppVersions(versionInfo.appVersion, release.version) !== 0
    ) {
      throw new Error(
        `Downloaded archive version (${versionInfo.appVersion}) does not match requested release (${release.version}).`
      )
    }
    const arch = release.assetName === orcadLinuxServerAssetName('arm64') ? 'arm64' : 'x64'
    if (
      release.assetName !== orcadLinuxServerAssetName(arch) ||
      versionInfo.target !== `linux-${arch}-glibc`
    ) {
      throw new Error(`Release archive ${release.assetName} has incompatible target metadata.`)
    }
    const orcadDir = join(topDir, 'orcad')
    const fullVersion = await readSlotVersion(orcadDir, versionInfo.orcadVersion, signal)
    if (versionInfo.runtime === 'standalone-bun') {
      for (const rel of ['orcad', 'bin/orca-terminal-host', 'bin/orca-sidecar']) {
        const entryStat = await stat(join(orcadDir, ...rel.split('/')))
        if (!entryStat.isFile() || !(entryStat.mode & 0o111)) {
          throw new Error(`Release archive is missing executable orcad/${rel}.`)
        }
      }
      const { bunVersion, fallback } = versionInfo
      const fallbackDir = join(topDir, ORCAD_RELEASE_FALLBACK_DIRNAME)
      const node = fallback
        ? await readExtractedNodeOrcad(
            {
              topDir,
              orcadDir: fallbackDir,
              fullVersion: await readSlotVersion(fallbackDir, fallback.orcadVersion, signal),
              nodeVersion: fallback.nodeVersion
            },
            signal
          )
        : undefined
      signal?.throwIfAborted()
      return {
        runtime: 'standalone-bun',
        stagingDir,
        topDir,
        orcadDir,
        appVersion: versionInfo.appVersion,
        fullVersion,
        ...(bunVersion ? { bunVersion } : {}),
        ...(node ? { fallback: node } : {})
      }
    }
    const node = await readExtractedNodeOrcad(
      { topDir, orcadDir, fullVersion, nodeVersion: versionInfo.nodeVersion },
      signal
    )
    signal?.throwIfAborted()
    return { ...node, stagingDir, topDir, appVersion: versionInfo.appVersion }
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch((cleanupError: unknown) => {
      throw new AggregateError([error, cleanupError], 'Release staging and scratch cleanup failed.')
    })
    signal?.throwIfAborted()
    throw error
  }
}
