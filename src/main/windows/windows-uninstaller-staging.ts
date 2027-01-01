import { tmpdir } from 'node:os'
import { win32 } from 'node:path'

// The uninstaller stages the install in $PLUGINSDIR\old-install ($PLUGINSDIR is %TEMP%\ns*.tmp);
// a failed update leaves Orca running from that copy, which must not become InstallLocation (#54220).
const UNINSTALLER_STAGING_DIRECTORY = /[\\/]ns[^\\/]*\.tmp[\\/]old-install$/i
const WINDOWS_WELL_KNOWN_TEMP_ROOT = /(?:^|[\\/])(?:appdata[\\/]local|windows)[\\/]temp[\\/]/i

function normalizeWindowsPath(value: string): string {
  // A bare drive ("c:") stays as is: win32.normalize would turn it into the drive-relative "c:.".
  const resolved = !value || /^[a-z]:$/i.test(value) ? value : win32.normalize(value)
  return resolved.replace(/\\+$/, '').toLowerCase()
}

function isPathWithinRoot(normalizedPath: string, root: string): boolean {
  const normalizedRoot = normalizeWindowsPath(root)
  if (!normalizedRoot) {
    return false
  }
  // A drive-root Temp (RAM disk) owns only the ns*.tmp folders NSIS creates directly in it, not the whole drive.
  if (/^[a-z]:$/.test(normalizedRoot)) {
    return normalizeWindowsPath(win32.dirname(win32.dirname(normalizedPath))) === normalizedRoot
  }
  return normalizedPath.startsWith(`${normalizedRoot}\\`)
}

function defaultWindowsTempRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = [env.TEMP, env.TMP, tmpdir()]
  if (env.SystemRoot) {
    roots.push(win32.join(env.SystemRoot, 'Temp'))
  }
  if (env.windir) {
    roots.push(win32.join(env.windir, 'Temp'))
  }
  return roots.filter((root): root is string => Boolean(root))
}

export function isUninstallerStagingDirectory(
  installDirectory: string,
  tempRoots: readonly string[] = defaultWindowsTempRoots()
): boolean {
  if (!UNINSTALLER_STAGING_DIRECTORY.test(installDirectory)) {
    return false
  }
  const normalizedDir = normalizeWindowsPath(installDirectory)
  if (WINDOWS_WELL_KNOWN_TEMP_ROOT.test(normalizedDir)) {
    return true
  }
  return tempRoots.some((root) => isPathWithinRoot(normalizedDir, root))
}
