import { homedir, platform } from 'node:os'
import path from 'node:path'
import { stat } from 'node:fs/promises'

// Ghostty's XDG config home; on Windows its lookup falls back to LOCALAPPDATA.
export function ghosttyConfigHome(home: string, plat: NodeJS.Platform): string {
  if (plat === 'win32') {
    return process.env.XDG_CONFIG_HOME || process.env.LOCALAPPDATA || home
  }
  return process.env.XDG_CONFIG_HOME || path.posix.join(home, '.config')
}

// Load config.ghostty before legacy config; later files override earlier ones.
function withFilenames(dirs: string[]): string[] {
  return dirs.flatMap((dir) => [
    path.posix.join(dir, 'config.ghostty'),
    path.posix.join(dir, 'config')
  ])
}

function windowsConfigPaths(configHome: string): string[] {
  const base = path.win32.join(configHome, 'ghostty')
  return [path.win32.join(base, 'config.ghostty'), path.win32.join(base, 'config')]
}

// Ghostty never reads APPDATA, but older Orca builds looked there, so a config kept only there still imports.
function windowsRoamingConfigPaths(): string[] {
  return platform() === 'win32' && process.env.APPDATA
    ? windowsConfigPaths(process.env.APPDATA)
    : []
}

export function getGhosttyConfigPaths(): string[] {
  const home = homedir()
  const plat = platform()

  switch (plat) {
    case 'darwin':
      // Ghostty gives XDG paths priority over native macOS paths.
      return withFilenames([
        path.posix.join(ghosttyConfigHome(home, plat), 'ghostty'),
        path.posix.join(home, 'Library', 'Application Support', 'com.mitchellh.ghostty')
      ])
    case 'linux':
      return withFilenames([path.posix.join(ghosttyConfigHome(home, plat), 'ghostty')])
    case 'win32':
      return windowsConfigPaths(ghosttyConfigHome(home, plat))
    case 'aix':
    case 'android':
    case 'cygwin':
    case 'freebsd':
    case 'haiku':
    case 'netbsd':
    case 'openbsd':
    case 'sunos':
      return []
  }
}

async function existingFiles(paths: string[]): Promise<string[]> {
  const found: string[] = []
  for (const p of paths) {
    try {
      const s = await stat(p)
      if (s.isFile()) {
        found.push(p)
      }
    } catch {
      // Unreadable candidates must not prevent probing the remaining locations.
    }
  }
  return found
}

export async function findGhosttyConfigPaths(): Promise<string[]> {
  const found = await existingFiles(getGhosttyConfigPaths())
  // Fallback only: discovered files merge with later ones overriding, so Roaming must not shadow Ghostty's own config.
  return found.length > 0 ? found : existingFiles(windowsRoamingConfigPaths())
}

export async function findGhosttyConfigPath(): Promise<string | null> {
  const paths = await findGhosttyConfigPaths()
  return paths[0] ?? null
}
