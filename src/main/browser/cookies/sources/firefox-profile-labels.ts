import type { DiscoveredFirefoxProfile } from './firefox-profile-discovery'

export function firefoxPathSpelling(folder: string): string {
  return process.platform === 'win32'
    ? folder.replace(/^[a-z]:/, (drive) => drive.toUpperCase())
    : folder
}

// Bind the name only after discovery so an alias cannot change a saved profile ID.
export function applyFirefoxProfileNames(
  folders: DiscoveredFirefoxProfile[],
  names: ReadonlyMap<string, string>,
  resolved: ReadonlyMap<string, string>,
  inodeByFolder: ReadonlyMap<string, string | null>
): void {
  const canonical = new Map<string, string>()
  for (const [folder, real] of resolved) {
    const inode = inodeByFolder.get(folder)
    if (inode && !canonical.has(inode)) {
      canonical.set(inode, real)
    }
  }
  function target(folder: string): string {
    const inode = inodeByFolder.get(folder)
    return firefoxPathSpelling((inode && canonical.get(inode)) ?? resolved.get(folder) ?? folder)
  }
  const aliases = new Map<string, string>()
  for (const [folder, name] of names) {
    const path = target(folder)
    if (!aliases.has(path)) {
      aliases.set(path, name)
    }
  }
  for (const profile of folders) {
    const path = target(firefoxPathSpelling(profile.folder))
    profile.name = names.get(path) ?? aliases.get(path) ?? profile.name
  }
}
