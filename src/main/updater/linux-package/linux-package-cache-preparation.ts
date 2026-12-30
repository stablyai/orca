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
  removeCachedLinuxPackageArtifact,
  resolveReadOnlyPendingCacheEntryPath,
  resolveReadOnlyPendingDirectory,
  safeGet,
  streamSha512,
  type CachedEntryIdentity
} from './linux-package-cache-containment'

export type PrepareLinuxPackageCacheOptions = { signal?: AbortSignal }

export type RetainedLinuxPackageCandidate = {
  packageType: LinuxRootPackageType
  version: string
  path: string
  sha512: string
}

type PendingUpdateInfo = { fileName: string; sha512: string | null }

type CacheCandidate = {
  packageType: LinuxRootPackageType
  canonicalPath: string
  fileName: string
  sha512: string | null
  digestSource: 'release' | 'metadata' | 'none'
}

type PreparationContext = {
  version: string
  packageType: LinuxRootPackageType
  pendingPath: string
  pendingInfo: PendingUpdateInfo | null
  autoUpdater: unknown
  helper: Record<string, unknown> | null
  retained: RetainedLinuxPackageCandidate | null
}

async function resolveDownloadHelper(
  autoUpdater: unknown
): Promise<Record<string, unknown> | null> {
  const existing = safeGet(autoUpdater, 'downloadedUpdateHelper')
  if (isRecord(existing)) {
    return existing
  }
  const factory = safeGet(autoUpdater, 'getOrCreateDownloadHelper')
  if (typeof factory !== 'function') {
    return null
  }
  const created: unknown = await Promise.resolve()
    .then(() => Reflect.apply(factory, autoUpdater, []))
    .catch(() => null)
  return isRecord(created) ? created : null
}

function resolveConfiguredUpdaterDirName(
  helper: Record<string, unknown> | null,
  cacheRoot: string,
  realCacheRoot: string
): string {
  const candidates: [unknown, boolean][] = [
    [safeGet(helper, 'cacheDir'), false],
    [safeGet(helper, 'cacheDirForPendingUpdate'), true]
  ]
  for (const [raw, isPending] of candidates) {
    if (typeof raw !== 'string' || !path.isAbsolute(raw) || raw.includes('\0')) {
      continue
    }
    const resolved = path.resolve(raw)
    if (isPending && path.basename(resolved) !== PENDING_DIRECTORY_NAME) {
      continue
    }
    const dir = isPending ? path.dirname(resolved) : resolved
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
  try {
    const pathname = decodeURIComponent(new URL(url, 'http://update-file-name.invalid/').pathname)
    const fileName = path.posix.basename(pathname)
    return isValidPendingPackageFileName(fileName, packageType) ? fileName : null
  } catch {
    return null
  }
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
  const entries =
    Array.isArray(rawFiles) && rawFiles.length > 0
      ? rawFiles.map((entry) => ({ url: safeGet(entry, 'url'), sha512: safeGet(entry, 'sha512') }))
      : typeof rawPath === 'string'
        ? [{ url: rawPath, sha512: safeGet(info, 'sha512') }]
        : []

  const matched: { fileName: string; url: string; sha512: string | null }[] = []
  for (const entry of entries) {
    const fileName = extractDecodedPackageFileName(entry.url, packageType)
    if (fileName) {
      matched.push({
        fileName,
        url: typeof entry.url === 'string' ? entry.url : '',
        sha512: typeof entry.sha512 === 'string' ? entry.sha512 : null
      })
    }
  }
  if (matched.length === 0) {
    return null
  }
  const selected = matched.find((entry) => entry.url.includes(process.arch)) ?? matched[0]
  let validSha512: string | null = null
  for (const entry of matched) {
    if (entry.fileName !== selected.fileName) {
      continue
    }
    if (
      !entry.sha512 ||
      !decodeExpectedDigest(entry.sha512) ||
      (validSha512 !== null && validSha512 !== entry.sha512)
    ) {
      validSha512 = null
      break
    }
    validSha512 = entry.sha512
  }
  return {
    packageType,
    canonicalPath: path.join(pendingPath, selected.fileName),
    fileName: selected.fileName,
    sha512: validSha512,
    digestSource: validSha512 ? 'release' : 'none'
  }
}

async function readPendingUpdateInfo(
  pendingPath: string,
  packageType: LinuxRootPackageType
): Promise<PendingUpdateInfo | null> {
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
    return {
      fileName,
      sha512: typeof sha512 === 'string' && decodeExpectedDigest(sha512) ? sha512 : null
    }
  } catch {
    return null
  }
}

function addDeduplicatedCandidate(
  candidates: Map<string, CacheCandidate>,
  candidate: CacheCandidate | null
): void {
  if (!candidate) {
    return
  }
  const existing = candidates.get(candidate.canonicalPath)
  if (
    !existing ||
    (candidate.sha512 !== null &&
      (existing.sha512 === null ||
        (existing.digestSource !== 'release' && candidate.digestSource === 'release')))
  ) {
    // Prefer a valid release digest over metadata or absent digests.
    candidates.set(candidate.canonicalPath, candidate)
  }
}

async function resolveCanonicalReleaseCandidate(
  packageType: LinuxRootPackageType,
  pendingPath: string,
  rawPath: string,
  rawSha512: string | null
): Promise<CacheCandidate | null> {
  const canonicalPath = await resolveReadOnlyPendingCacheEntryPath(rawPath, packageType).catch(
    () => null
  )
  if (!canonicalPath || path.dirname(canonicalPath) !== pendingPath) {
    return null
  }
  const validSha512 =
    typeof rawSha512 === 'string' && decodeExpectedDigest(rawSha512) ? rawSha512 : null
  return {
    packageType,
    canonicalPath,
    fileName: path.basename(canonicalPath),
    sha512: validSha512,
    digestSource: validSha512 ? 'release' : 'none'
  }
}

async function collectLinuxPackageCacheCandidates(
  ctx: PreparationContext
): Promise<CacheCandidate[]> {
  const { version, packageType, pendingPath, pendingInfo, autoUpdater, helper, retained } = ctx
  const candidates = new Map<string, CacheCandidate>()
  const add = (candidate: CacheCandidate | null): void =>
    addDeduplicatedCandidate(candidates, candidate)
  add(resolveReleasePackageCandidate(autoUpdater, version, packageType, pendingPath))
  if (retained) {
    add(
      await resolveCanonicalReleaseCandidate(
        packageType,
        pendingPath,
        retained.path,
        retained.sha512
      )
    )
  }
  const helperFile = safeGet(helper, 'file')
  const helperVersion = safeGet(safeGet(helper, 'versionInfo'), 'version')
  if (
    typeof helperFile === 'string' &&
    path.isAbsolute(helperFile) &&
    helperFile.toLowerCase().endsWith(`.${packageType}`) &&
    (typeof helperVersion !== 'string' || helperVersion === version)
  ) {
    const rawHelperSha512 = safeGet(safeGet(safeGet(helper, 'fileInfo'), 'info'), 'sha512')
    add(
      await resolveCanonicalReleaseCandidate(
        packageType,
        pendingPath,
        helperFile,
        typeof rawHelperSha512 === 'string' ? rawHelperSha512 : null
      )
    )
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
      add({
        packageType,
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

const READ_ONLY_ALIAS_ERROR =
  'Updater cache directory alias cannot be modified without a verified cached package.'

async function verifyFileSha512(
  filePath: string,
  expectedDigest: Buffer,
  signal?: AbortSignal
): Promise<'match' | 'mismatch' | 'aborted' | 'missing'> {
  let actualDigest: Buffer
  try {
    actualDigest = await streamSha512(filePath, signal)
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) {
      return 'aborted'
    }
    if (isRecord(error) && error.code === 'ENOENT') {
      return 'missing'
    }
    // Transient read failure is unreadable, not corrupt: preserve the file and stop the transfer safely.
    throw new Error('Could not read cached update package before downloading.')
  }
  if (signal?.aborted) {
    return 'aborted'
  }
  return actualDigest.byteLength === expectedDigest.byteLength &&
    timingSafeEqual(actualDigest, expectedDigest)
    ? 'match'
    : 'mismatch'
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
  const expectedDigest =
    !hasNativeCrossSessionValidator && candidate.sha512
      ? decodeExpectedDigest(candidate.sha512)
      : null
  if (!expectedDigest) {
    return
  }
  if ((await verifyFileSha512(candidate.canonicalPath, expectedDigest, signal)) === 'mismatch') {
    await evictBadCandidate(candidate, updaterDirName, entryIdentity, signal)
  }
}

async function verifyReadOnlyAliasReuse(
  ctx: PreparationContext,
  signal?: AbortSignal
): Promise<void> {
  const { version, packageType, pendingPath, pendingInfo, autoUpdater, helper, retained } = ctx
  if (!pendingInfo?.sha512 || pendingInfo.sha512 !== pendingInfo.sha512.trim()) {
    throw new Error(READ_ONLY_ALIAS_ERROR)
  }
  const release = resolveReleasePackageCandidate(autoUpdater, version, packageType, pendingPath)
  const hasNativeUpdater =
    typeof safeGet(autoUpdater, 'downloadUpdate') === 'function' ||
    safeGet(autoUpdater, 'updateInfoAndProvider') !== undefined
  const expected =
    hasNativeUpdater || release
      ? release
      : retained
        ? await resolveCanonicalReleaseCandidate(
            packageType,
            pendingPath,
            retained.path,
            retained.sha512
          )
        : null
  const expectedDigest =
    expected?.sha512 &&
    expected.fileName === pendingInfo.fileName &&
    expected.sha512 === pendingInfo.sha512
      ? decodeExpectedDigest(expected.sha512)
      : null
  if (!expected || !expectedDigest) {
    throw new Error(READ_ONLY_ALIAS_ERROR)
  }
  if (helper && safeGet(helper, 'versionInfo') != null) {
    const helperFile = safeGet(helper, 'file')
    const helperCanonical =
      typeof helperFile === 'string'
        ? await resolveReadOnlyPendingCacheEntryPath(helperFile, packageType).catch(() => null)
        : null
    if (
      safeGet(safeGet(helper, 'versionInfo'), 'version') !== version ||
      safeGet(safeGet(safeGet(helper, 'fileInfo'), 'info'), 'sha512') !== expected.sha512 ||
      (helperFile != null && helperCanonical !== expected.canonicalPath)
    ) {
      throw new Error(READ_ONLY_ALIAS_ERROR)
    }
  }
  const stats = await fsp.lstat(expected.canonicalPath).catch(() => null)
  if (
    !stats ||
    stats.isSymbolicLink() ||
    !stats.isFile() ||
    ((await verifyFileSha512(expected.canonicalPath, expectedDigest, signal)) !== 'match' &&
      !signal?.aborted)
  ) {
    throw new Error(READ_ONLY_ALIAS_ERROR)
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
  const resolvedPending = await resolveReadOnlyPendingDirectory(
    realCacheRoot,
    updaterDirName
  ).catch(() => {
    throw new Error('Updater cache directory is not a valid directory.')
  })
  if (!resolvedPending || signal?.aborted) {
    return
  }
  if (!resolvedPending.pendingPath) {
    if (resolvedPending.isReadOnlyAlias) {
      throw new Error(READ_ONLY_ALIAS_ERROR)
    }
    return
  }
  const { pendingPath, isReadOnlyAlias } = resolvedPending
  const pendingInfo = await readPendingUpdateInfo(pendingPath, packageType)
  if (signal?.aborted) {
    return
  }
  const matchingRetained =
    retained?.packageType === packageType && retained.version === version ? retained : null
  const ctx: PreparationContext = {
    version,
    packageType,
    pendingPath,
    pendingInfo,
    autoUpdater,
    helper,
    retained: matchingRetained
  }
  if (isReadOnlyAlias) {
    await verifyReadOnlyAliasReuse(ctx, signal)
    return
  }
  // Native cross-session restart validation already hashes regular files; same-session fast path only checks pathExists.
  const hasNativeCrossSessionValidator =
    typeof safeGet(autoUpdater, 'downloadUpdate') === 'function' &&
    helper !== null &&
    safeGet(helper, 'versionInfo') == null &&
    matchingRetained === null
  for (const candidate of await collectLinuxPackageCacheCandidates(ctx)) {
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
