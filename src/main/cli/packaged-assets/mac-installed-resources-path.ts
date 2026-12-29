import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { macTemporaryCopyIdOf } from '#shared/desktop-distribution/macos/mac-temporary-app-copy'
import { errorMessage } from '#shared/errors/error-message'

const installedByTemporary = new Map<string, string>()

async function readMountTable(): Promise<string> {
  return (await runProcess({ program: '/sbin/mount', args: [], timeoutMs: 5_000 })).stdout
}

/** Finds the app behind a macOS temporary copy; startup awaits it before any launcher path is used. */
export async function locateInstalledMacApp(
  resourcesPath: string,
  readMounts = readMountTable
): Promise<void> {
  const id = macTemporaryCopyIdOf(resourcesPath)
  if (!id) {
    return
  }
  try {
    const mountPoint = `/AppTranslocation/${id} (`
    const line = (await readMounts()).split('\n').find((entry) => entry.includes(mountPoint))
    const bundle = line && /^(\/.+\.app) on \//.exec(line)?.[1]
    if (bundle) {
      installedByTemporary.set(resourcesPath, join(bundle, 'Contents', 'Resources'))
    }
  } catch (error) {
    console.warn('[cli] Could not find the installed app:', errorMessage(error))
  }
}

/** Resources that outlive this run; null when only a temporary copy is known. */
export function installedMacResourcesPath(resourcesPath: string): string | null {
  return macTemporaryCopyIdOf(resourcesPath)
    ? (installedByTemporary.get(resourcesPath) ?? null)
    : resourcesPath
}
