import { constants as fsConstants } from 'node:fs'
import { access, lstat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { appImageNamespaceKey } from '../../../shared/desktop-distribution/appimage/appimage-cache-identity'
import { appImageEphemeralRootOf } from '../../../shared/desktop-distribution/appimage/appimage-ephemeral-root'
import {
  readAppImageExtractedVersionAsync,
  resolveAppImageExtractedRootAsync
} from '../../cli/appimage/appimage-extracted-resources'
import {
  extractedRootAt,
  getAppImageCacheRootPath,
  resolveAppImageExtractedRoot
} from '../../cli/appimage/appimage-extracted-root'
import { resolveAppImageGenerationOfRoot } from '../../cli/appimage/appimage-generation-lease'

/**
 * Linux AppImage daemon bindings. A mount-launched daemon has APPIMAGE/APPDIR scrubbed, so the
 * launcher hands it the AppImage source plus the extracted generation resolved at launch: the
 * mutable pathname alone could be replaced by an update while the daemon stays alive.
 */
export const ORCA_APPIMAGE_SOURCE_PATH_ENV = 'ORCA_APPIMAGE_SOURCE_PATH'
export const ORCA_APPIMAGE_GENERATION_ROOT_ENV = 'ORCA_APPIMAGE_GENERATION_ROOT'
export const ORCA_APPIMAGE_APP_VERSION_ENV = 'ORCA_APPIMAGE_APP_VERSION'

export function rustPtyHostBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'orca-terminal-host.exe' : 'orca-terminal-host'
}

export type RustPtyHostAppImageContext = {
  candidates: string[]
  /** The process runs from an AppImage mount or extract-and-run dir; ephemeral host paths are unusable. */
  appImageContext: boolean
}

export type RustPtyHostAppImageLookup = {
  platform?: NodeJS.Platform
  execPath?: string
  env?: NodeJS.ProcessEnv
  cacheRootPath?: string
  expectedVersion?: string | null
}

function absolutePath(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed !== undefined && trimmed.length > 0 && isAbsolute(trimmed) ? trimmed : null
}

/** Only a process running from an AppImage's own ephemeral payload trusts AppImage env. */
export function isAppImageExecPath(execPath: string): boolean {
  return appImageEphemeralRootOf(execPath) !== null
}

/**
 * Binds the launching AppImage's extracted generation for a daemon child. The generation may still
 * be unpublished (late publication); the binding keeps the daemon off any later AppImage at the path.
 */
export function appImageHostBindingEnv(
  appImage: { appImagePath: string; appVersion: string } | undefined,
  context: {
    platform?: NodeJS.Platform
    execPath?: string
    env?: NodeJS.ProcessEnv
    cacheRootPath?: string
  } = {}
): Record<string, string> {
  if ((context.platform ?? process.platform) !== 'linux') {
    return {}
  }
  const env = context.env ?? process.env
  const execPath = context.execPath ?? process.execPath
  const sourcePath = appImage
    ? absolutePath(appImage.appImagePath)
    : isAppImageExecPath(execPath)
      ? absolutePath(env.APPIMAGE)
      : null
  if (!sourcePath) {
    return {}
  }
  const generation = resolveAppImageExtractedRoot({
    appImagePath: sourcePath,
    ...(context.cacheRootPath ? { cacheRootPath: context.cacheRootPath } : {})
  })
  if (!generation) {
    return {}
  }
  const expectedVersion =
    appImage?.appVersion?.trim() || (hasAppEnvironment() ? getAppEnvironment().getVersion() : '')
  if (!expectedVersion) {
    return {}
  }
  return {
    [ORCA_APPIMAGE_SOURCE_PATH_ENV]: sourcePath,
    [ORCA_APPIMAGE_GENERATION_ROOT_ENV]: generation.rootPath,
    [ORCA_APPIMAGE_APP_VERSION_ENV]: expectedVersion
  }
}

function hasAppImageHostBinding(env: NodeJS.ProcessEnv): boolean {
  return Boolean(
    env[ORCA_APPIMAGE_SOURCE_PATH_ENV]?.trim() ||
    env[ORCA_APPIMAGE_GENERATION_ROOT_ENV]?.trim() ||
    env[ORCA_APPIMAGE_APP_VERSION_ENV]?.trim()
  )
}

/** Shared completeness and version checks for an extracted generation (mirrors daemon generation launch). */
async function usableAppImageGenerationRoot(
  cacheRootPath: string,
  generationRoot: string,
  expectedVersion: string
): Promise<string | null> {
  const location = resolveAppImageGenerationOfRoot(cacheRootPath, generationRoot)
  if (!location) {
    return null
  }
  const root = extractedRootAt(location.rootPath, cacheRootPath)
  // Extraction publishes the payload launcher atomically; a missing or non-executable one means
  // an incomplete copy.
  const launcher = await lstat(root.payloadLauncherPath).catch(() => null)
  const launcherExecutable =
    launcher?.isFile() === true &&
    (await access(root.payloadLauncherPath, fsConstants.X_OK).then(
      () => true,
      () => false
    ))
  if (!launcherExecutable) {
    return null
  }
  // A generation stamped for another release cannot serve this daemon's PTYs.
  if ((await readAppImageExtractedVersionAsync(root)) !== expectedVersion) {
    return null
  }
  return location.rootPath
}

export async function resolveRustPtyHostAppImageContext(
  lookup: RustPtyHostAppImageLookup = {}
): Promise<RustPtyHostAppImageContext> {
  const platform = lookup.platform ?? process.platform
  const execPath = lookup.execPath ?? process.execPath
  const env = lookup.env ?? process.env
  if (platform !== 'linux' || !isAppImageExecPath(execPath)) {
    // Unrelated inherited AppImage env must not pick the host or relax candidate filtering.
    return { candidates: [], appImageContext: false }
  }
  const cacheRootPath = resolve(lookup.cacheRootPath ?? getAppImageCacheRootPath())
  const binName = rustPtyHostBinaryName(platform)
  const candidateFor = (rootPath: string): RustPtyHostAppImageContext => ({
    candidates: [join(rootPath, 'resources', 'bin', binName)],
    appImageContext: true
  })
  if (hasAppImageHostBinding(env)) {
    const sourcePath = absolutePath(env[ORCA_APPIMAGE_SOURCE_PATH_ENV])
    const generationRoot = absolutePath(env[ORCA_APPIMAGE_GENERATION_ROOT_ENV])
    const expectedVersion = env[ORCA_APPIMAGE_APP_VERSION_ENV]?.trim()
    if (!sourcePath || !generationRoot || !expectedVersion) {
      return { candidates: [], appImageContext: true }
    }
    const rootPath = await usableAppImageGenerationRoot(
      cacheRootPath,
      generationRoot,
      expectedVersion
    )
    const location = rootPath ? resolveAppImageGenerationOfRoot(cacheRootPath, rootPath) : null
    if (!rootPath || !location || location.namespaceKey !== appImageNamespaceKey(sourcePath)) {
      return { candidates: [], appImageContext: true }
    }
    return candidateFor(rootPath)
  }
  // AppImage window or extract-and-run: resolve the generation of the AppImage this process runs.
  const appEnvironmentVersion = hasAppEnvironment() ? getAppEnvironment().getVersion() : null
  const expectedVersion =
    lookup.expectedVersion || appEnvironmentVersion || env.ORCA_APP_VERSION?.trim() || null
  const sourcePath = absolutePath(env.APPIMAGE)
  if (!sourcePath || !expectedVersion) {
    return { candidates: [], appImageContext: true }
  }
  const extracted = await resolveAppImageExtractedRootAsync({
    appImagePath: sourcePath,
    cacheRootPath
  })
  if (!extracted) {
    return { candidates: [], appImageContext: true }
  }
  const rootPath = await usableAppImageGenerationRoot(
    cacheRootPath,
    extracted.rootPath,
    expectedVersion
  )
  return rootPath ? candidateFor(rootPath) : { candidates: [], appImageContext: true }
}
