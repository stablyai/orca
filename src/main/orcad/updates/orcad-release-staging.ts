import { randomUUID } from 'node:crypto'
import { access, constants, lstat, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  ORCAD_TARBALL_LAUNCHER_REL,
  ORCAD_TARBALL_RELEASES_DIR,
  hasValidOrcadReleaseTree,
  isValidMatchingOrcadRelease,
  parseOrcadTarballVersionFile,
  resolveOrcadCurrentReleasePath,
  safeRealpath,
  type OrcadTarballInstall
} from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-layout'
import {
  listLiveOrcadLeasedReleases,
  withOrcadInstallLock
} from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-lock'
import {
  pruneOrcadReleasesUnlocked,
  removeOrphanedOrcadStagingDirs
} from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-migration'
import type { MainHttpClient } from '../../network/http-client'
import {
  downloadVerifiedArchive,
  extractRuntimeArchive
} from '../../node-runtime/runtime-archive-download'
import {
  createCheckedOrcadUpdateFetcher,
  fetchOrcadReleaseSha256,
  type OrcadReleaseCandidate
} from './orcad-release-source'

const LAUNCHER_PROBE_TIMEOUT_MS = 15_000

export type StagedOrcadRelease = {
  tag: string
  version: string
  releaseRelative: string
  sha256: string
}

async function defaultProbeLauncher(launcherPath: string): Promise<string | null> {
  try {
    const result = await runProcess({
      program: launcherPath,
      args: ['--version'],
      timeoutMs: LAUNCHER_PROBE_TIMEOUT_MS,
      maxOutputBytes: 64 * 1024
    })
    if (result.code === 0 && !result.timedOut) {
      return null
    }
    const detail = result.timedOut ? 'timed out' : result.stderr.trim().split('\n')[0]
    return detail || `exit ${String(result.code)}`
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** Reuse an immutable valid `releases/<version>`, or download, verify SHA-256, extract, probe, and promote it under the install lock. */
export async function stageOrcadTarballRelease(input: {
  install: OrcadTarballInstall
  candidate: OrcadReleaseCandidate
  fetcher: MainHttpClient['fetch']
  extractArchive?: typeof extractRuntimeArchive
  probeLauncher?: (launcherPath: string) => Promise<string | null>
  onProgress?: (percent: number) => void
  checkAlive?: (pid: number) => boolean
}): Promise<StagedOrcadRelease> {
  const { install, candidate, fetcher } = input
  const checkedFetcher = createCheckedOrcadUpdateFetcher(fetcher, candidate.allowLoopbackHttp)
  const extract = input.extractArchive ?? extractRuntimeArchive
  const probe = input.probeLauncher ?? defaultProbeLauncher
  const sums = await fetchOrcadReleaseSha256(
    candidate.sumsUrl,
    candidate.asset,
    fetcher,
    candidate.allowLoopbackHttp
  )
  if (sums.kind === 'missing') {
    throw new Error('Release checksum manifest did not include this server archive.')
  }
  if (sums.kind === 'error') {
    throw new Error(sums.message)
  }
  const releasesDir = join(install.installRoot, ORCAD_TARBALL_RELEASES_DIR)
  const releaseRelative = `${ORCAD_TARBALL_RELEASES_DIR}/${candidate.version}`
  const targetDir = join(releasesDir, candidate.version)

  // Immutable release reuse: if another profile already promoted a valid target release, never rebuild or remove it.
  if (await isValidMatchingOrcadRelease(targetDir, candidate.version, install.arch)) {
    const existingLauncher = join(targetDir, ...ORCAD_TARBALL_LAUNCHER_REL.split('/'))
    if ((await probe(existingLauncher)) === null) {
      const reused = await withOrcadInstallLock(
        install.installRoot,
        async () => {
          if (!(await isValidMatchingOrcadRelease(targetDir, candidate.version, install.arch))) {
            return false
          }
          await pruneOrcadReleasesUnlocked(install.installRoot, {
            activeVersion: install.version,
            pendingVersion: candidate.version,
            checkAlive: input.checkAlive
          })
          return true
        },
        { checkAlive: input.checkAlive }
      )
      if (reused) {
        input.onProgress?.(100)
        return {
          tag: candidate.tag,
          version: candidate.version,
          releaseRelative,
          sha256: sums.sha256
        }
      }
    }
  }

  await mkdir(releasesDir, { recursive: true, mode: 0o755 })
  await removeOrphanedOrcadStagingDirs(releasesDir, input.checkAlive)
  const stagingDir = join(releasesDir, `.staging-${process.pid}-${randomUUID().slice(0, 8)}`)
  await mkdir(stagingDir, { recursive: true, mode: 0o700 })
  const archivePath = join(stagingDir, candidate.asset)
  try {
    await downloadVerifiedArchive(
      { label: 'Orca server', url: candidate.archiveUrl, archiveSha256: sums.sha256 },
      archivePath,
      checkedFetcher,
      undefined,
      undefined,
      (bytes) => {
        // Estimate progress up to 85% while streaming; 90-100% covers extraction and verification.
        input.onProgress?.(Math.min(85, Math.round((bytes / (75 * 1024 * 1024)) * 85)))
      }
    )
    input.onProgress?.(90)
    const extractedDir = join(stagingDir, 'extracted')
    await mkdir(extractedDir, { recursive: true, mode: 0o700 })
    const extracted = await extract({ label: 'Orca server' }, archivePath, extractedDir)
    if (extracted.code !== 0 || extracted.timedOut) {
      const detail = extracted.timedOut ? 'timed out' : extracted.stderr.trim().split('\n')[0]
      throw new Error(
        detail
          ? `Could not extract the verified Orca server archive: ${detail}`
          : 'Could not extract the verified Orca server archive.'
      )
    }
    const entries = await readdir(extractedDir)
    if (entries.length !== 1) {
      throw new Error('Orca server archive did not contain a single release directory.')
    }
    const releaseDir = join(extractedDir, entries[0])
    if (!(await lstat(releaseDir)).isDirectory()) {
      throw new Error('Orca server archive top-level entry is not a directory.')
    }
    const parsedVersion = parseOrcadTarballVersionFile(
      await readFile(join(releaseDir, 'VERSION'), 'utf8').catch(() => '')
    )
    if (
      !parsedVersion ||
      parsedVersion.version !== candidate.version ||
      parsedVersion.arch !== install.arch
    ) {
      throw new Error(
        `Downloaded archive did not match Orca ${candidate.version} (${install.arch}).`
      )
    }
    if (!(await hasValidOrcadReleaseTree(releaseDir))) {
      throw new Error('Downloaded Orca server archive is missing required runtime files.')
    }
    const candidateLauncher = join(releaseDir, ...ORCAD_TARBALL_LAUNCHER_REL.split('/'))
    await access(candidateLauncher, constants.X_OK)
    const probeError = await probe(candidateLauncher)
    if (probeError) {
      throw new Error(`Downloaded Orca ${candidate.version} failed preflight check: ${probeError}`)
    }

    await withOrcadInstallLock(
      install.installRoot,
      async () => {
        // Re-check under lock: if a concurrent profile promoted this version while we downloaded, keep it immutable.
        if (!(await isValidMatchingOrcadRelease(targetDir, candidate.version, install.arch))) {
          const [targetResolved, activeResolved, currentResolved, liveLeases] = await Promise.all([
            safeRealpath(targetDir),
            safeRealpath(install.releaseRoot),
            resolveOrcadCurrentReleasePath(install.installRoot),
            listLiveOrcadLeasedReleases(install.installRoot, input.checkAlive)
          ])
          if (
            targetResolved === activeResolved ||
            targetResolved === currentResolved ||
            liveLeases.has(releaseRelative)
          ) {
            throw new Error(`Orca ${candidate.version} is currently in use and cannot be replaced.`)
          }
          await rm(targetDir, { recursive: true, force: true })
          await rename(releaseDir, targetDir)
        }
        // Retire superseded uninstalled downloads so repeated downloads stay bounded on disk.
        await pruneOrcadReleasesUnlocked(install.installRoot, {
          activeVersion: install.version,
          pendingVersion: candidate.version,
          checkAlive: input.checkAlive
        })
      },
      { checkAlive: input.checkAlive }
    )
    return {
      tag: candidate.tag,
      version: candidate.version,
      releaseRelative,
      sha256: sums.sha256
    }
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
