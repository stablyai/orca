import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'

export const ORCA_APPIMAGE_GENERATION_ROOT_ENV = 'ORCA_APPIMAGE_GENERATION_ROOT'
export const ORCA_APPIMAGE_APP_VERSION_ENV = 'ORCA_APPIMAGE_APP_VERSION'

type RunningAppImageGeneration = { rootPath: string; appVersion: string }

let ownRootPath: string | undefined

export function setRunningAppImageGenerationRoot(rootPath: string | undefined): void {
  // Keep the first: a later APPIMAGE lookup can find a replaced file, which is another build.
  ownRootPath ??= rootPath
}

/** The extracted copy of the running build, possibly still unpacking. A daemon inherits its window's. */
export function runningAppImageGeneration(): RunningAppImageGeneration | null {
  if (ownRootPath) {
    return { rootPath: ownRootPath, appVersion: getAppEnvironment().getVersion() }
  }
  const rootPath = process.env[ORCA_APPIMAGE_GENERATION_ROOT_ENV]
  const appVersion = process.env[ORCA_APPIMAGE_APP_VERSION_ENV]
  return rootPath && isAbsolute(rootPath) && appVersion ? { rootPath, appVersion } : null
}

export function runningAppImageGenerationEnv(): Record<string, string> {
  const generation = runningAppImageGeneration()
  return generation
    ? {
        [ORCA_APPIMAGE_GENERATION_ROOT_ENV]: generation.rootPath,
        [ORCA_APPIMAGE_APP_VERSION_ENV]: generation.appVersion
      }
    : {}
}

/** Extraction publishes a copy with one rename, so a readable version stamp means it is complete. */
export async function isRunningAppImageGenerationReady(): Promise<boolean> {
  const generation = runningAppImageGeneration()
  if (!generation) {
    return false
  }
  try {
    const stamp: unknown = JSON.parse(
      await readFile(
        join(generation.rootPath, 'resources/app.asar.unpacked/out/package.json'),
        'utf8'
      )
    )
    return (
      typeof stamp === 'object' &&
      stamp !== null &&
      'version' in stamp &&
      stamp.version === generation.appVersion
    )
  } catch {
    return false
  }
}
