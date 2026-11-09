import {
  cachedPersistedWindowsPathSegments,
  mergePersistedWindowsPathAsync
} from '../../pty/environment/windows-environment-path'
import { mergeWindowsPathSegments } from '../../pty/environment/windows-path-segment-merge'
import { createWindowsAppPathSnapshot } from '../../pty/environment/windows-app-path'
import {
  readGuestWindowsDriveMounts,
  readGuestWindowsDriveMountsAsync,
  withoutWindowsDriveMountDirs
} from '../../wsl/filesystem/wsl-guest-windows-drive-path'

function stringOnlyProcessEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      result[key] = value
    }
  }
  return result
}

async function preflightEnvForMounts(
  guestWindowsDriveMounts: readonly string[],
  options?: { useCachedWindowsPathOnly?: boolean }
): Promise<Record<string, string> | undefined> {
  if (process.platform !== 'win32') {
    if (guestWindowsDriveMounts.length === 0) {
      return undefined
    }
    // In a WSL guest, detection must find the Linux CLI, not a Windows shim on /mnt/<drive>.
    const env = stringOnlyProcessEnv(process.env)
    env.PATH = withoutWindowsDriveMountDirs(env.PATH ?? '', guestWindowsDriveMounts)
    return env
  }
  const env = createWindowsAppPathSnapshot(process.env)
  if (options?.useCachedWindowsPathOnly) {
    mergeWindowsPathSegments(env, cachedPersistedWindowsPathSegments(), 'win32', process.env)
  } else {
    // Repopulate once if cold/invalidated (e.g. WM_SETTINGCHANGE), otherwise merge persisted Windows PATH.
    await mergePersistedWindowsPathAsync(env)
  }
  return env
}

export function buildLocalPreflightEnv(
  guestWindowsDriveMounts: readonly string[] = readGuestWindowsDriveMounts(),
  options?: { useCachedWindowsPathOnly?: boolean }
): Promise<Record<string, string> | undefined> {
  return preflightEnvForMounts(guestWindowsDriveMounts, options)
}

/** `buildLocalPreflightEnv` without its synchronous mount read. */
export async function buildLocalPreflightEnvAsync(): Promise<Record<string, string> | undefined> {
  return preflightEnvForMounts(await readGuestWindowsDriveMountsAsync())
}
