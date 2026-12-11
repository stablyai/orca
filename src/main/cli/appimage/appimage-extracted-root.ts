import { readlinkSync } from 'node:fs'
import { mkdir, mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { resolveCachedAppImagePayloadRoot } from './appimage-cache-layout'
import { removeExtractedAppImagePayload } from './appimage-payload-removal'
import { LINUX_CLI_COMMAND_NAME } from '../packaged-assets/bundled-cli-launcher-path'
import {
  appImageCacheDigest,
  appImageNamespaceKey,
  resolveAppImageCacheKey
} from '../../../shared/desktop-distribution/appimage/appimage-cache-identity'
import {
  APPIMAGE_EXTRACTION_TIMEOUT_MS,
  getAppImageActiveExtractionPath,
  pruneAppImageExtractedRoots,
  trackAppImageExtraction
} from './appimage-extraction-pruning'
import type { AppImageDescriptor } from '../../updater/linux-package/appimage-descriptor'
import type { AppImageRuntimeIdentityInput } from '../../updater/linux-package/appimage-runtime-identity'
import {
  isAppImageStableLauncherReady,
  publishAppImageLauncherEndpoint,
  resolveAppImageLauncherEndpointPath,
  resolveAppImageStableLauncherPath
} from './appimage-stable-launcher'
import {
  acquireAppImageExtractionDescriptor,
  hasPayloadLauncher,
  publishExtractedRoot,
  recordAppImageSource,
  runAppImageExtract,
  runAppImageExtractFromDescriptor,
  type AppImageExtractRunner
} from './appimage-extract-runner'

export { runAppImageExtract, type AppImageExtractRunner }

const CACHE_DIR_SEGMENTS = ['orca', 'appimage'] as const
const EXTRACT_OUTPUT_DIR = 'squashfs-root'
const MAX_GENERATION_ATTEMPTS = 2
const EXTRACTION_STAGING_PREFIX = '.extract-'

export type AppImageExtractedRoot = {
  rootPath: string
  payloadLauncherPath: string
  stableLauncherPath: string
}

export type AppImageExtractionOptions = {
  appImagePath: string
  /** Retained no-follow descriptor from runtime validation; avoids re-opening the pathname. */
  appImageDescriptor?: AppImageDescriptor
  /** When set, validate and bind to the running AppImage via O_NOFOLLOW instead of opening appImagePath directly. */
  runtimeIdentity?: AppImageRuntimeIdentityInput
  /** Where the AppImage will run from once installed, when that is not `appImagePath` yet. */
  installedAppImagePath?: string
  cacheRootPath?: string
  runExtract?: AppImageExtractRunner
  /** Absolute time (ms) by which every extraction attempt must have finished. */
  deadlineAt?: number
  signal?: AbortSignal
}

export function getAppImageCacheRootPath(homePath = homedir()): string {
  const xdgCacheHome = process.env.XDG_CACHE_HOME
  const cacheHome =
    xdgCacheHome && isAbsolute(xdgCacheHome) ? xdgCacheHome : join(homePath, '.cache')
  return join(cacheHome, ...CACHE_DIR_SEGMENTS)
}

export function resolveAppImageExtractedRoot(
  options: AppImageExtractionOptions
): AppImageExtractedRoot | null {
  const descriptor = options.appImageDescriptor
  const cacheKey = descriptor
    ? descriptor.matchesCurrentStats()
      ? descriptor.cacheKey
      : null
    : resolveAppImageCacheKey(options.appImagePath)
  if (!cacheKey) {
    return null
  }
  const cacheRootPath = resolveAppImageCacheRootPath(options)
  const rootPath = join(resolveAppImageNamespacePath(options), cacheKey)
  return extractedRootAt(rootPath, cacheRootPath)
}

export function isAppImageExtractedLauncherPath(
  options: AppImageExtractionOptions,
  candidatePath: string,
  launcherName = LINUX_CLI_COMMAND_NAME
): boolean {
  if (!isAbsolute(candidatePath)) {
    return false
  }
  const cacheRootPath = resolveAppImageCacheRootPath(options)
  if (
    launcherName === LINUX_CLI_COMMAND_NAME &&
    resolve(candidatePath) === resolveAppImageStableLauncherPath(cacheRootPath)
  ) {
    return true
  }

  return resolveCachedAppImagePayloadRoot(cacheRootPath, candidatePath, launcherName) !== null
}

export function isAppImageExtractionComplete(root: AppImageExtractedRoot): boolean {
  return hasPayloadLauncher(root.rootPath)
}

export function isAppImageInstalledLauncherCurrent(options: AppImageExtractionOptions): boolean {
  const root = resolveAppImageExtractedRoot(options)
  const cacheRootPath = resolveAppImageCacheRootPath(options)
  if (
    !root ||
    !isAppImageStableLauncherReady(cacheRootPath) ||
    !hasPayloadLauncher(root.rootPath)
  ) {
    return false
  }
  const endpointPath = resolveAppImageLauncherEndpointPath(cacheRootPath, 'installed')
  try {
    return resolve(dirname(endpointPath), readlinkSync(endpointPath)) === root.payloadLauncherPath
  } catch {
    return false
  }
}

export function isAppImageInstalledLauncherOwnedBySibling(
  options: AppImageExtractionOptions
): boolean {
  const cacheRootPath = resolveAppImageCacheRootPath(options)
  const endpointPath = resolveAppImageLauncherEndpointPath(cacheRootPath, 'installed')
  try {
    const targetPath = resolve(dirname(endpointPath), readlinkSync(endpointPath))
    const targetRoot = resolveCachedAppImagePayloadRoot(cacheRootPath, targetPath)
    return (
      targetRoot !== null &&
      hasPayloadLauncher(targetRoot) &&
      dirname(targetRoot) !== resolveAppImageNamespacePath(options) &&
      dirname(targetRoot) !== resolveLegacyAppImageNamespacePath(options)
    )
  } catch {
    return false
  }
}

export async function ensureAppImageExtractedRoot(
  options: AppImageExtractionOptions
): Promise<AppImageExtractedRoot | null> {
  const maxAttempts = options.appImageDescriptor ? 1 : MAX_GENERATION_ATTEMPTS
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (options.signal?.aborted || remainingExtractionMs(options) <= 0) {
      return null
    }
    const acquired = acquireAppImageExtractionDescriptor(options)
    if (!acquired) {
      return null
    }
    const { descriptor, owned } = acquired
    try {
      const root = resolveExtractedRootFromDescriptor(options, descriptor)
      if (!root) {
        return null
      }
      const complete = isAppImageExtractionComplete(root)
        ? descriptor.matchesCurrentStats()
        : await extractAppImageGeneration(options, root, descriptor)
      if (!complete || !descriptor.matchesCurrentStats() || !isAppImageExtractionComplete(root)) {
        await cleanFailedEndpointPublication(root)
        continue
      }
      const launcherPath = publishAppImageLauncherEndpoint(
        resolveAppImageCacheRootPath(options),
        'installed',
        root.payloadLauncherPath
      )
      if (launcherPath === root.stableLauncherPath) {
        await rm(getAppImageActiveExtractionPath(root.rootPath), { force: true }).catch(() => {})
        await recordAppImageSource(dirname(root.rootPath), installedPathOf(options))
        return root
      }
      await cleanFailedEndpointPublication(root)
    } finally {
      if (owned) {
        descriptor.close()
      }
    }
  }
  return null
}

/** Prepare daemon/update copies without publishing a CLI endpoint or pruning generations. */
export async function stageAppImageExtractedRoot(
  options: AppImageExtractionOptions
): Promise<AppImageExtractedRoot | null> {
  if (options.signal?.aborted) {
    return null
  }
  const acquired = acquireAppImageExtractionDescriptor(options)
  if (!acquired) {
    return null
  }
  const { descriptor, owned } = acquired
  try {
    const root = resolveExtractedRootFromDescriptor(options, descriptor)
    if (!root) {
      return null
    }
    if (!isAppImageExtractionComplete(root)) {
      const extracted = await extractAppImageGeneration(options, root, descriptor)
      // Staging never publishes a launcher, so it needs no publication marker.
      await rm(getAppImageActiveExtractionPath(root.rootPath), { force: true }).catch(() => {})
      if (!extracted) {
        return null
      }
    }
    if (!descriptor.matchesCurrentStats() || !isAppImageExtractionComplete(root)) {
      return null
    }
    await recordAppImageSource(dirname(root.rootPath), installedPathOf(options))
    return root
  } finally {
    if (owned) {
      descriptor.close()
    }
  }
}

async function cleanFailedEndpointPublication(root: AppImageExtractedRoot): Promise<void> {
  await rm(getAppImageActiveExtractionPath(root.rootPath), { force: true }).catch(() => {})
  await pruneAppImageExtractedRoots(root.rootPath)
}

async function extractAppImageGeneration(
  options: AppImageExtractionOptions,
  root: AppImageExtractedRoot,
  descriptor: AppImageDescriptor
): Promise<boolean> {
  const namespacePath = dirname(root.rootPath)
  await mkdir(namespacePath, { recursive: true })
  const stagingPath = await mkdtemp(join(namespacePath, EXTRACTION_STAGING_PREFIX))
  const stopTracking = trackAppImageExtraction(stagingPath)
  try {
    const timeoutMs = remainingExtractionMs(options)
    if (options.signal?.aborted || timeoutMs <= 0 || !descriptor.matchesCurrentStats()) {
      return false
    }
    const runner = options.runExtract ?? runAppImageExtractFromDescriptor
    await runner(options.appImagePath, stagingPath, timeoutMs, descriptor.fd, options.signal)
    const extractedPath = join(stagingPath, EXTRACT_OUTPUT_DIR)
    if (
      options.signal?.aborted ||
      !hasPayloadLauncher(extractedPath) ||
      !descriptor.matchesCurrentStats()
    ) {
      return false
    }
    await writeFile(getAppImageActiveExtractionPath(root.rootPath), '')
    return await publishExtractedRoot(extractedPath, root.rootPath)
  } catch {
    // A concurrent extractor may have published the same payload first; still require descriptor proof.
    return (
      !options.signal?.aborted &&
      descriptor.matchesCurrentStats() &&
      isAppImageExtractionComplete(root)
    )
  } finally {
    stopTracking()
    await removeExtractedAppImagePayload(stagingPath).catch(() => {})
    await rmdir(namespacePath).catch(() => {})
  }
}

function remainingExtractionMs(options: AppImageExtractionOptions): number {
  return options.deadlineAt === undefined
    ? APPIMAGE_EXTRACTION_TIMEOUT_MS
    : Math.min(APPIMAGE_EXTRACTION_TIMEOUT_MS, options.deadlineAt - Date.now())
}

export function resolveAppImageNamespacePath(options: AppImageExtractionOptions): string {
  return join(resolveAppImageCacheRootPath(options), appImageNamespaceKey(installedPathOf(options)))
}

function installedPathOf(options: AppImageExtractionOptions): string {
  return options.installedAppImagePath ?? options.appImagePath
}

/** The namespace pre-lease builds used for this AppImage path. */
export function resolveLegacyAppImageNamespacePath(options: AppImageExtractionOptions): string {
  return join(resolveAppImageCacheRootPath(options), appImageCacheDigest(options.appImagePath))
}

export function resolveAppImageCacheRootPath(options: AppImageExtractionOptions): string {
  return resolve(options.cacheRootPath ?? getAppImageCacheRootPath())
}

function extractedRootAt(rootPath: string, cacheRootPath: string): AppImageExtractedRoot {
  return {
    rootPath,
    payloadLauncherPath: join(rootPath, 'resources', 'bin', LINUX_CLI_COMMAND_NAME),
    stableLauncherPath: resolveAppImageStableLauncherPath(cacheRootPath)
  }
}

function resolveExtractedRootFromDescriptor(
  options: AppImageExtractionOptions,
  descriptor: AppImageDescriptor
): AppImageExtractedRoot | null {
  if (!descriptor.matchesCurrentStats()) {
    return null
  }
  const cacheRootPath = resolveAppImageCacheRootPath(options)
  const rootPath = join(resolveAppImageNamespacePath(options), descriptor.cacheKey)
  return extractedRootAt(rootPath, cacheRootPath)
}
