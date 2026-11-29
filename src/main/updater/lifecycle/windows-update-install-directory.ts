import { readdirSync } from 'node:fs'
import { win32 } from 'node:path'
import { PRODUCT_NAME } from '../../../shared/app-lifecycle/identity/product-identity'

const UNINSTALLER_NAME = `Uninstall ${PRODUCT_NAME}.exe`
const INSTALL_DIRECTORIES = new Set(['locales', 'resources'])
// Exact names for Electron's non-binary top-level files: a broad .txt/.json/.html/.log match would
// let user documents pass, and the next RMDir /r of InstallLocation would delete them.
const INSTALL_FILES = new Set([
  `${PRODUCT_NAME}.exe`.toLowerCase(),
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

// The pinned folder becomes InstallLocation, which later updates and uninstalls wipe with RMDir /r;
// pin only a folder holding nothing but an installed Kairo layout so no unrelated files are ever deleted.
function isDedicatedKairoInstallDirectory(directory: string): boolean {
  if (win32.parse(directory).root === directory) {
    return false
  }
  try {
    const entries = readdirSync(directory, { withFileTypes: true })
    if (!entries.some((entry) => entry.isFile() && entry.name === UNINSTALLER_NAME)) {
      return false
    }
    return entries.every((entry) =>
      entry.isDirectory()
        ? INSTALL_DIRECTORIES.has(entry.name.toLowerCase())
        : entry.isFile() &&
          (INSTALL_FILES.has(entry.name.toLowerCase()) || INSTALL_RUNTIME_BINARY.test(entry.name))
    )
  } catch {
    return false
  }
}

// NSIS updates install to the registry's InstallLocation, which a moved install leaves pointing at the
// default per-user folder; returns the running folder to pass as /D= so the update replaces the copy the user runs.
export function resolveWindowsUpdateInstallDirectory(
  platform: NodeJS.Platform,
  exePath: string
): string | undefined {
  if (platform !== 'win32') {
    return undefined
  }
  const installDirectory = win32.dirname(exePath)
  // spawn quotes a spaced arg as "/D=...", and NSIS keeps the trailing quote in INSTDIR, breaking the update.
  if (/\s/.test(installDirectory) || !isDedicatedKairoInstallDirectory(installDirectory)) {
    return undefined
  }
  return installDirectory
}
