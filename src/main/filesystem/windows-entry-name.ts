import { lstat } from 'node:fs/promises'
import { basename, dirname, sep } from 'node:path'
import { isWindowsReservedDeviceEntryName } from '../../shared/file-access/windows-path-access'
import { parseWslUncPath } from '../../shared/file-access/wsl-paths'
import { isENOENT } from './local-file-io/filesystem-path-containment'

// Follow the injected path flavor so Windows rules are testable on every host.
export function usesWindowsPaths(): boolean {
  return sep === '\\'
}

/** Windows device names remain devices through extensions, trailing spaces/dots and alternate streams. */
export function isWindowsReservedDeviceName(filePath: string): boolean {
  if (!usesWindowsPaths()) {
    return false
  }
  // Anchored single pass: stripping trailing dots/spaces with a regex is quadratic on long runs.
  return isWindowsReservedDeviceEntryName(basename(filePath))
}

// Why: Node creates through `\\?\`, so Windows keeps these as entries Explorer, cmd and Git can't open,
// and a `:` writes a hidden stream (`notes.md:draft` lands inside notes.md).
export function isWindowsUnusableEntryName(targetPath: string): boolean {
  if (!usesWindowsPaths() || parseWslUncPath(targetPath)) {
    return false
  }
  return isWindowsReservedDeviceName(targetPath) || /[. ]$|[<>:"|?*]/.test(basename(targetPath))
}

export function assertWindowsUsableEntryName(targetPath: string): void {
  if (isWindowsUnusableEntryName(targetPath)) {
    throw new Error(`'${basename(targetPath)}' can't be used as a file or folder name on Windows`)
  }
}

/** Checks the new entry and every missing parent a recursive create would add (`aux/notes.md`). */
export async function assertWindowsUsableNewPath(targetPath: string): Promise<void> {
  if (!usesWindowsPaths() || parseWslUncPath(targetPath)) {
    return
  }
  // An existing entry keeps its name: creating over it fails later with "already exists".
  for (let entry = targetPath; !(await entryExists(entry)); entry = dirname(entry)) {
    assertWindowsUsableEntryName(entry)
    if (dirname(entry) === entry) {
      return
    }
  }
}

async function entryExists(entry: string): Promise<boolean> {
  return lstat(entry).then(
    () => true,
    (error) => !isENOENT(error)
  )
}
