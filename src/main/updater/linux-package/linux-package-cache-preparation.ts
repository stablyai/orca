import { timingSafeEqual } from 'node:crypto'
import type fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { LinuxRootPackageType } from '#shared/updater/update-status-types'
import { readLinuxPackageType } from './linux-update-package-type'
import {
  DEFAULT_UPDATER_CACHE_DIR_NAME,
  PENDING_DIRECTORY_NAME,
  UPDATE_INFO_FILE_NAME,
  UPDATE_INFO_MAX_BYTES,
  captureEntryIdentity,
  decodeExpectedDigest,
  getUpdaterCacheRoot,
  isAbortError,
  isRecord,
  isValidDirectorySegment,
  isValidPendingPackageFileName,
  openPinnedPendingDirectory,
  removeCachedLinuxPackageArtifact,
  resolveReadOnlyPendingCacheEntryPath,
  safeGet,
  streamSha512,
  type CachedEntryIdentity,
  type PinnedPendingDirectory
} from './linux-package-cache-containment'

export type PrepareLinuxPackageCacheOptions = {
  signal?: AbortSignal
}

export type RetainedLinuxPackageCandidate = {
  packageType: LinuxRootPackageType
  version: string
  path: string
  sha512: string
}

type CacheCandidate = {
  packageType: LinuxRootPackageType
  version: string
  canonicalPath: string
  fileName: string
  sha512: string | null
  digestSource: 'release' | 'metadata' | 'none'
}

async function resolveDownloadHelper(
  autoUpdater: unknown
): Promise<Record<string, unknown> | null> {
  const existing = safeGet(autoUpdater, 'downloadedUpdateHelper')
  if (isRecord(existing)) {
    return existing
  }
  const factory = safeGet(autoUpdater, 'getOrCreateDownloadHelper')
  if (typeof factory === 'function') {
    try {
      const created: unknown = await Reflect.apply(factory, autoUpdater, [])
      return isRecord(created) ? created : null
    } catch {
      return null
    }
  }
  return null
}

function resolveConfiguredUpdaterDirName(
  helper: Record<string, unknown> | null,
  cacheRoot: string,
  realCacheRoot: string
): string {
  const candidateDirs: string[] = []
  const cacheDir = safeGet(helper, 'cacheDir')
  if (typeof cacheDir === 'string' && path.isAbsolute(cacheDir) && !cacheDir.includes('\0')) {
    candidateDirs.push(path.resolve(cacheDir))
  }
  const pendingDir = safeGet(helper, 'cacheDirForPendingUpdate')
  if (
    typeof pendingDir === 'string' &&
    path.isAbsolute(pendingDir) &&
    !pendingDir.includes('\0') &&
    path.basename(path.resolve(pendingDir)) === PENDING_DIRECTORY_NAME
  ) {
    candidateDirs.push(path.dirname(path.resolve(pendingDir)))
  }
  for (const dir of candidateDirs) {
    const parent = path.dirname(dir)
    const dirName = path.basename(dir)
    if (isValidDirectorySegment(dirName) && (parent === cacheRoot || parent === realCacheRoot)) {
      return dirName
    }
  }
  return DEFAULT_UPDATER_CACHE_DIR_NAME
}

function extractDecodedPackageFileName(
  url: unknown,
  packageType: LinuxRootPackageType
): string | null {
  if (typeof url !== 'string' || url.length === 0) {
    return null
  }
  let pathname: string
  try {
    pathname = decodeURIComponent(new URL(url, 'http://update-file-name.invalid/').pathname)
  } catch {
    return null
  }
  const fileName = path.posix.basename(pathname)
  return isValidPendingPackageFileName(fileName, packageType) ? fileName : null
}

function resolveReleasePackageCandidate(
  autoUpdater: unknown,
  version: string,
  packageType: LinuxRootPackageType,
  pendingPath: string
): CacheCandidate | null {
  const info = safeGet(safeGet(autoUpdater, 'updateInfoAndProvider'), 'info')
  if (!isRecord(info) || safeGet(info, 'version') !== version) {
    return null
  }
  const rawFiles = safeGet(info, 'files')
  const rawPath = safeGet(info, 'path')
  const entries: { url: unknown; sha512: unknown }[] =
    Array.isArray(rawFiles) && rawFiles.length > 0
      ? rawFiles.map((entry) => ({ url: safeGet(entry, 'url'), sha512: safeGet(entry, 'sha512') }))
      : typeof rawPath === 'string'
        ? [{ url: rawPath, sha512: safeGet(info, 'sha512') }]
        : []

  const matched = entries
    .map((entry) => ({
      fileName: extractDecodedPackageFileName(entry.url, packageType),
      url: typeof entry.url === 'string' ? entry.url : '',
      sha512: typeof entry.sha512 === 'string' ? entry.sha512 : null
    }))
    .filter(
      (entry): entry is { fileName: string; url: string; sha512: string | null } =>
        entry.fileName !== null
    )

  if (matched.length === 0) {
    return null
  }
  const selected = matched.find((entry) => entry.url.includes(process.arch)) ?? matched[0]
  let validSha512: string | null = null
  for (const entry of matched) {
    if (entry.fileName !== selected.fileName) {
      continue
    }
    if (!entry.sha512 || !decodeExpectedDigest(entry.sha512)) {
      validSha512 = null
      break
    }
    if (validSha512 !== null && validSha512 !== entry.sha512) {
      validSha512 = null
      break
    }
    validSha512 = entry.sha512
  }
  return {
    packageType,
    version,
    canonicalPath: path.join(pendingPath, selected.fileName),
    fileName: selected.fileName,
    sha512: validSha512,
    digestSource: validSha512 ? 'release' : 'none'
  }
}

async function readPendingUpdateInfo(
  pendingPath: string,
  packageType: LinuxRootPackageType
): Promise<{ fileName: string; sha512: string | null } | null> {
  try {
    const infoPath = path.join(pendingPath, UPDATE_INFO_FILE_NAME)
    const stats = await fsp.lstat(infoPath)
    if (stats.isSymbolicLink() || !stats.isFile() || stats.size > UPDATE_INFO_MAX_BYTES) {
      return null
    }
    const parsed: unknown = JSON.parse(await fsp.readFile(infoPath, 'utf8'))
    if (!isRecord(parsed)) {
      return null
    }
    const { fileName, sha512 } = parsed
    if (typeof fileName !== 'string' || !isValidPendingPackageFileName(fileName, packageType)) {
      return null
    }
    const validSha512 = typeof sha512 === 'string' && decodeExpectedDigest(sha512) ? sha512 : null
    return { fileName, sha512: validSha512 }
  } catch {
    return null
  }
}

function addDeduplicatedCandidate(
  candidates: Map<string, CacheCandidate>,
  candidate: CacheCandidate
): void {
  const existing = candidates.get(candidate.canonicalPath)
  if (!existing) {
    candidates.set(candidate.canonicalPath, candidate)
    return
  }
  // Prefer a valid release digest over metadata or absent digests.
  if (candidate.sha512 === null) {
    return
  }
  if (
    existing.sha512 === null ||
    (existing.digestSource !== 'release' && candidate.digestSource === 'release')
  ) {
    candidates.set(candidate.canonicalPath, candidate)
  }
}

async function addCanonicalPathCandidate(
  candidates: Map<string, CacheCandidate>,
  params: {
    version: string
    packageType: LinuxRootPackageType
    pendingPath: string
    rawPath: string
    rawSha512: string | null
    digestSource: 'release' | 'metadata'
  }
): Promise<void> {
  let canonicalPath: string | null
  try {
    canonicalPath = await resolveReadOnlyPendingCacheEntryPath(params.rawPath, params.packageType)
  } catch {
    canonicalPath = null
  }
  if (!canonicalPath || path.dirname(canonicalPath) !== params.pendingPath) {
    return
  }
  const validSha512 =
    typeof params.rawSha512 === 'string' && decodeExpectedDigest(params.rawSha512)
      ? params.rawSha512
      : null
  addDeduplicatedCandidate(candidates, {
    packageType: params.packageType,
    version: params.version,
    canonicalPath,
    fileName: path.basename(canonicalPath),
    sha512: validSha512,
    digestSource: validSha512 ? params.digestSource : 'none'
  })
}

async function collectLinuxPackageCacheCandidates(params: {
  version: string
  packageType: LinuxRootPackageType
  pendingPath: string
  pendingInfo: { fileName: string; sha512: string | null } | null
  autoUpdater: unknown
  helper: Record<string, unknown> | null
  retained: RetainedLinuxPackageCandidate | null
}): Promise<CacheCandidate[]> {
  const { version, packageType, pendingPath, pendingInfo, autoUpdater, helper, retained } = params
  const candidates = new Map<string, CacheCandidate>()

  const releaseCandidate = resolveReleasePackageCandidate(
    autoUpdater,
    version,
    packageType,
    pendingPath
  )
  if (releaseCandidate) {
    addDeduplicatedCandidate(candidates, releaseCandidate)
  }
  if (retained) {
    await addCanonicalPathCandidate(candidates, {
      version,
      packageType,
      pendingPath,
      rawPath: retained.path,
      rawSha512: retained.sha512,
      digestSource: 'release'
    })
  }
  if (helper) {
    const helperFile = safeGet(helper, 'file')
    const helperVersionRaw = safeGet(safeGet(helper, 'versionInfo'), 'version')
    const helperVersion = typeof helperVersionRaw === 'string' ? helperVersionRaw : null
    if (
      typeof helperFile === 'string' &&
      path.isAbsolute(helperFile) &&
      helperFile.toLowerCase().endsWith(`.${packageType}`) &&
      (helperVersion === null || helperVersion === version)
    ) {
      const rawHelperSha512 = safeGet(safeGet(safeGet(helper, 'fileInfo'), 'info'), 'sha512')
      await addCanonicalPathCandidate(candidates, {
        version,
        packageType,
        pendingPath,
        rawPath: helperFile,
        rawSha512: typeof rawHelperSha512 === 'string' ? rawHelperSha512 : null,
        digestSource: 'release'
      })
    }
  }
  if (pendingInfo) {
    const metaCanonicalPath = path.join(pendingPath, pendingInfo.fileName)
    const releaseCandidates = [...candidates.values()]
    const matchesKnownTarget =
      releaseCandidates.length === 0 ||
      candidates.has(metaCanonicalPath) ||
      (pendingInfo.sha512 !== null &&
        releaseCandidates.some((candidate) => candidate.sha512 === pendingInfo.sha512))
    if (matchesKnownTarget) {
      addDeduplicatedCandidate(candidates, {
        packageType,
        version,
        canonicalPath: metaCanonicalPath,
        fileName: pendingInfo.fileName,
        sha512: pendingInfo.sha512,
        digestSource: pendingInfo.sha512 ? 'metadata' : 'none'
      })
    }
  }
  return [...candidates.values()]
}

async function evictBadCandidate(
  candidate: CacheCandidate,
  updaterDirName: string,
  entryIdentity: CachedEntryIdentity,
  signal?: AbortSignal
): Promise<void> {
  const removed = await removeCachedLinuxPackageArtifact(
    { packageType: candidate.packageType, path: candidate.canonicalPath },
    {
      updaterCacheDirName: updaterDirName,
      canMutate: () => !signal?.aborted,
      expectedEntry: entryIdentity
    }
  )
  if (!signal?.aborted && !removed) {
    throw new Error('Could not remove invalid cached update package before downloading.')
  }
}

async function inspectAndEvictCandidate(
  candidate: CacheCandidate,
  updaterDirName: string,
  hasNativeCrossSessionValidator: boolean,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    return
  }
  let stats: fs.Stats
  try {
    stats = await fsp.lstat(candidate.canonicalPath)
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      return
    }
    throw new Error('Could not verify cached update package before downloading.')
  }
  const entryIdentity = captureEntryIdentity(stats)
  if (stats.isSymbolicLink() || !stats.isFile()) {
    await evictBadCandidate(candidate, updaterDirName, entryIdentity, signal)
    return
  }
  if (hasNativeCrossSessionValidator || !candidate.sha512) {
    return
  }
  const expectedDigest = decodeExpectedDigest(candidate.sha512)
  if (!expectedDigest) {
    return
  }
  let actualDigest: Buffer
  try {
    actualDigest = await streamSha512(candidate.canonicalPath, signal)
  } catch (error) {
    if (signal?.aborted || isAbortError(error) || (isRecord(error) && error.code === 'ENOENT')) {
      return
    }
    // Transient read failure is unreadable, not corrupt: preserve the file and stop the transfer safely.
    throw new Error('Could not read cached update package before downloading.')
  }
  if (signal?.aborted) {
    return
  }
  if (
    actualDigest.byteLength !== expectedDigest.byteLength ||
    !timingSafeEqual(actualDigest, expectedDigest)
  ) {
    await evictBadCandidate(candidate, updaterDirName, entryIdentity, signal)
  }
}

/** Verifies any cached `.deb`/`.rpm` before download so damaged files are evicted while intact packages stay reusable. */
export async function prepareLinuxPackageCacheForDownloadWithRetained(params: {
  version: string
  autoUpdater?: unknown
  retained: RetainedLinuxPackageCandidate | null
  signal?: AbortSignal
}): Promise<void> {
  const { version, autoUpdater, retained, signal } = params
  if (signal?.aborted) {
    return
  }
  const packageType = await readLinuxPackageType()
  if (signal?.aborted || (packageType !== 'deb' && packageType !== 'rpm')) {
    return
  }
  const helper = await resolveDownloadHelper(autoUpdater)
  if (signal?.aborted) {
    return
  }
  const cacheRoot = path.resolve(getUpdaterCacheRoot())
  let realCacheRoot: string
  try {
    realCacheRoot = path.resolve(await fsp.realpath(cacheRoot))
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      return
    }
    throw new Error('Could not access updater cache directory before downloading.')
  }
  const updaterDirName = resolveConfiguredUpdaterDirName(helper, cacheRoot, realCacheRoot)
  let pinned: PinnedPendingDirectory
  try {
    pinned = await openPinnedPendingDirectory(realCacheRoot, updaterDirName)
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      return
    }
    throw new Error('Updater cache directory is not a valid directory.')
  }
  let pendingPath: string
  let pendingInfo: { fileName: string; sha512: string | null } | null
  try {
    pendingPath = pinned.pendingPath
    pendingInfo = await readPendingUpdateInfo(pendingPath, packageType)
  } finally {
    await pinned.close()
  }
  if (signal?.aborted) {
    return
  }

  const matchingRetained =
    retained && retained.packageType === packageType && retained.version === version
      ? retained
      : null
  const candidates = await collectLinuxPackageCacheCandidates({
    version,
    packageType,
    pendingPath,
    pendingInfo,
    autoUpdater,
    helper,
    retained: matchingRetained
  })
  // Native cross-session restart validation already hashes regular files; same-session fast path only checks pathExists.
  const hasNativeCrossSessionValidator =
    typeof safeGet(autoUpdater, 'downloadUpdate') === 'function' &&
    helper !== null &&
    safeGet(helper, 'versionInfo') == null &&
    matchingRetained === null

  for (const candidate of candidates) {
    await inspectAndEvictCandidate(
      candidate,
      updaterDirName,
      hasNativeCrossSessionValidator,
      signal
    )
    if (signal?.aborted) {
      return
    }
  }
}
