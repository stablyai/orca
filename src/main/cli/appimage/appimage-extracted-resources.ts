import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { appImageCacheKeyFromStats } from '../../../shared/desktop-distribution/appimage/appimage-cache-identity'
import {
  hasPayloadLauncherAsync,
  type AppImageExtractedRoot,
  type AppImageExtractionOptions
} from './appimage-extract-runner'
import {
  extractedRootAt,
  resolveAppImageCacheRootPath,
  resolveAppImageNamespacePath
} from './appimage-extracted-root'

type AsyncAppImageExtractionOptions = Pick<
  AppImageExtractionOptions,
  'appImagePath' | 'installedAppImagePath' | 'cacheRootPath'
>

/** Async counterpart of resolveAppImageExtractedRoot for event-loop callers. */
export async function resolveAppImageExtractedRootAsync(
  options: AsyncAppImageExtractionOptions
): Promise<AppImageExtractedRoot | null> {
  try {
    const stats = await lstat(options.appImagePath)
    if (!stats.isFile()) {
      return null
    }
    const rootPath = join(resolveAppImageNamespacePath(options), appImageCacheKeyFromStats(stats))
    return extractedRootAt(rootPath, resolveAppImageCacheRootPath(options))
  } catch {
    return null
  }
}

/** Async counterpart of isAppImageExtractionComplete for event-loop callers. */
export async function isAppImageExtractionCompleteAsync(
  root: AppImageExtractedRoot
): Promise<boolean> {
  return hasPayloadLauncherAsync(root.rootPath)
}

export function appImageExtractedResourcesPath(root: AppImageExtractedRoot): string {
  return join(root.rootPath, 'resources')
}

/** Version stamped into an extracted generation's unpacked package metadata. */
export async function readAppImageExtractedVersionAsync(
  root: AppImageExtractedRoot
): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(
        join(appImageExtractedResourcesPath(root), 'app.asar.unpacked', 'out', 'package.json'),
        'utf8'
      )
    )
    return typeof parsed === 'object' &&
      parsed !== null &&
      'version' in parsed &&
      typeof parsed.version === 'string'
      ? parsed.version
      : null
  } catch {
    return null
  }
}
