// Import-free so lightweight workers that map Git output paths never load the WSL probe/gate graph.
export const DEFAULT_WSL_AUTOMOUNT_ROOT = '/mnt/'

export const wslAutomountRoots = new Map<string, string>()
const changeListeners = new Set<() => void>()

export function distroKey(distro: string): string {
  return distro.trim().toLowerCase()
}

/** Every root a known WSL project's distro uses, the default always among them. */
export function knownWslAutomountRoots(): string[] {
  return [...new Set([DEFAULT_WSL_AUTOMOUNT_ROOT, ...wslAutomountRoots.values()])]
}

/** The root `distro` last reported since it started, `/mnt/` until read. */
export function wslAutomountRootFor(distro: string): string {
  return wslAutomountRoots.get(distroKey(distro)) ?? DEFAULT_WSL_AUTOMOUNT_ROOT
}

export function onWslAutomountRootsChanged(listener: () => void): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

export function notifyWslAutomountRootsChanged(): void {
  for (const listener of changeListeners) {
    listener()
  }
}

/** A WSL path under one of `roots` as its Windows drive path (`/mnt/c/x` → `C:\\x`); null otherwise. */
export function wslDrivePathUnderRoots(path: string, roots: readonly string[]): string | null {
  for (const root of roots) {
    const prefix = root.endsWith('/') ? root : `${root}/`
    const drive = path.startsWith(prefix)
      ? /^([a-z])(\/.*)?$/i.exec(path.slice(prefix.length))
      : null
    if (drive) {
      return `${drive[1].toUpperCase()}:${(drive[2] ?? '/').replace(/\//g, '\\')}`
    }
  }
  return null
}

/** `/mnt/c/` → `/mnt/`; `/c/` → `/`; null for anything else. */
export function parseWslAutomountRoot(drivePath: string | null): string | null {
  const match = drivePath?.trim().match(/^(\/(?:[^\n]*\/)?)[a-zA-Z]\/?$/)
  return match ? match[1] : null
}
