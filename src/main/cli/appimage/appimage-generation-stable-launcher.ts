import { dirname, join } from 'node:path'
import { CLI_COMMAND_NAME } from '../../../shared/app-lifecycle/identity/product-identity'
import { resolveAppImageGenerationOfExecutable } from '../../../shared/desktop-distribution/appimage/appimage-cache-identity'
import {
  isAppImageStableLauncherReady,
  resolveAppImageStableLauncherPath
} from './appimage-stable-launcher'

// Generation services lack $APPIMAGE; register the stable launcher so later pruning cannot break it.
export function resolveGenerationStableLauncherPath(resourcesPath: string): string | null {
  const generation = resolveAppImageGenerationOfExecutable(
    join(dirname(resourcesPath), CLI_COMMAND_NAME)
  )
  if (!generation || !isAppImageStableLauncherReady(generation.cacheRootPath)) {
    return null
  }
  return resolveAppImageStableLauncherPath(generation.cacheRootPath)
}
