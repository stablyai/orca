import type { DiscoveredFirefoxProfile } from './firefox-profile-discovery'

export function firefoxPathSpelling(folder: string): string {
  return process.platform === 'win32'
    ? folder.replace(/^[a-z]:/, (drive) => drive.toUpperCase())
    : folder
}

// Bind the name only after discovery so an alias cannot change a saved profile ID.
export function applyFirefoxProfileNames(
  folders: DiscoveredFirefoxProfile[],
  scannedCount: number,
  names: ReadonlyMap<string, string>,
  resolved: ReadonlyMap<string, string>,
  inodeByFolder: ReadonlyMap<string, string | null>
): void {
  if (names.size === 0) {
    return
  }
  const canonical = new Map<string, string>()
  for (const [folder, real] of resolved) {
    const inode = inodeByFolder.get(folder)
    if (inode && !canonical.has(inode)) {
      canonical.set(inode, real)
    }
  }
  // If realpath failed, bind aliases with a verified inode to the retained folder.
  for (const profile of folders) {
    const folder = firefoxPathSpelling(profile.folder)
    const inode = inodeByFolder.get(folder)
    if (inode && !canonical.has(inode)) {
      canonical.set(inode, folder)
    }
  }
  function target(folder: string): string {
    const inode = inodeByFolder.get(folder)
    return (inode && canonical.get(inode)) ?? resolved.get(folder) ?? folder
  }
  const aliases = new Map<string, string>()
  for (const [folder, name] of names) {
    const path = target(folder)
    if (!aliases.has(path)) {
      aliases.set(path, name)
    }
  }
  for (const [index, profile] of folders.entries()) {
    const folder = firefoxPathSpelling(profile.folder)
    const path = target(folder)
    const direct = index < scannedCount ? names.get(folder) : undefined
    profile.name = direct ?? names.get(path) ?? aliases.get(path) ?? profile.name
  }
}
