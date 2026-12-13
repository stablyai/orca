import { readdirSync, type Dirent } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { win32 } from 'node:path'

const UNINSTALLER_NAME = 'Uninstall Orca.exe'
const INSTALL_DIRECTORIES = new Set(['locales', 'resources'])
// Exact names for Electron's non-binary top-level files: a broad .txt/.json/.html/.log match would
// let user documents pass, and the next RMDir /r of InstallLocation would delete them.
const INSTALL_FILES = new Set([
  'orca.exe',
  UNINSTALLER_NAME.toLowerCase(),
  'icudtl.dat',
  'license.electron.txt',
  'licenses.chromium.html',
  'snapshot_blob.bin',
  'v8_context_snapshot.bin',
  'vk_swiftshader_icd.json'
])
// Electron upgrades add/rename runtime libraries and packs; only these binary types are matched by extension.
const INSTALL_RUNTIME_BINARY = /\.(?:dll|pak)$/i

function hasDedicatedOrcaInstallEntries(entries: readonly Dirent[]): boolean {
  if (!entries.some((entry) => entry.isFile() && entry.name === UNINSTALLER_NAME)) {
    return false
  }
  return entries.every((entry) =>
    entry.isDirectory()
      ? INSTALL_DIRECTORIES.has(entry.name.toLowerCase())
      : entry.isFile() &&
        (INSTALL_FILES.has(entry.name.toLowerCase()) || INSTALL_RUNTIME_BINARY.test(entry.name))
  )
}

// The pinned folder becomes InstallLocation, which later updates and uninstalls wipe with RMDir /r;
// pin only a folder holding nothing but an installed Orca layout so no unrelated files are ever deleted.
function isDedicatedOrcaInstallDirectory(directory: string): boolean {
  if (win32.parse(directory).root === directory) {
    return false
  }
  try {
    return hasDedicatedOrcaInstallEntries(readdirSync(directory, { withFileTypes: true }))
  } catch {
    return false
  }
}

async function isDedicatedOrcaInstallDirectoryAsync(directory: string): Promise<boolean> {
  if (win32.parse(directory).root === directory) {
    return false
  }
  try {
    return hasDedicatedOrcaInstallEntries(await readdir(directory, { withFileTypes: true }))
  } catch {
    return false
  }
}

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

function isUninstallerStagingDirectory(
  installDirectory: string,
  tempRoots: readonly string[]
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

// NSIS updates install to the registry's InstallLocation, which a moved install leaves pointing at the
// default per-user folder; returns the running folder to pass as /D= so the update replaces the copy the user runs.
export function resolveWindowsUpdateInstallDirectory(
  platform: NodeJS.Platform,
  exePath: string,
  tempRoots: readonly string[] = defaultWindowsTempRoots()
): string | undefined {
  if (platform !== 'win32') {
    return undefined
  }
  const installDirectory = win32.dirname(exePath)
  // spawn quotes a spaced arg as "/D=...", and NSIS keeps the trailing quote in INSTDIR, breaking the update.
  if (
    /\s/.test(installDirectory) ||
    isUninstallerStagingDirectory(installDirectory, tempRoots) ||
    !isDedicatedOrcaInstallDirectory(installDirectory)
  ) {
    return undefined
  }
  return installDirectory
}

export async function resolveWindowsUpdateInstallDirectoryAsync(
  platform: NodeJS.Platform,
  exePath: string,
  tempRoots: readonly string[] = defaultWindowsTempRoots()
): Promise<string | undefined> {
  if (platform !== 'win32') {
    return undefined
  }
  const installDirectory = win32.dirname(exePath)
  if (
    /\s/.test(installDirectory) ||
    isUninstallerStagingDirectory(installDirectory, tempRoots) ||
    !(await isDedicatedOrcaInstallDirectoryAsync(installDirectory))
  ) {
    return undefined
  }
  return installDirectory
}
