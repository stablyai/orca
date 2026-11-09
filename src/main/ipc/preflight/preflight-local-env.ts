import {
  mergePersistedWindowsPath,
  mergePersistedWindowsPathAsync
} from '../../pty/environment/windows-environment-path'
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

function posixPreflightEnv(
  guestWindowsDriveMounts: readonly string[]
): Record<string, string> | undefined {
  if (guestWindowsDriveMounts.length === 0) {
    return undefined
  }
  // In a WSL guest, detection must find the Linux CLI, not a Windows shim on /mnt/<drive>.
  const env = stringOnlyProcessEnv(process.env)
  env.PATH = withoutWindowsDriveMountDirs(env.PATH ?? '', guestWindowsDriveMounts)
  return env
}

/** `buildLocalPreflightEnv` without its synchronous mount and registry reads. */
export async function buildLocalPreflightEnvAsync(): Promise<Record<string, string> | undefined> {
  if (process.platform !== 'win32') {
    return posixPreflightEnv(await readGuestWindowsDriveMountsAsync())
  }
  const env = stringOnlyProcessEnv(process.env)
  await mergePersistedWindowsPathAsync(env)
  return env
}

export function buildLocalPreflightEnv(
  guestWindowsDriveMounts: readonly string[] = readGuestWindowsDriveMounts()
): Record<string, string> | undefined {
  if (process.platform !== 'win32') {
    return posixPreflightEnv(guestWindowsDriveMounts)
  }
  const env = stringOnlyProcessEnv(process.env)
  // The running app must merge persisted Windows PATH to see newly installed CLIs.
  mergePersistedWindowsPath(env)
  return env
}
