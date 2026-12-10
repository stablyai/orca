import { statfs } from 'node:fs/promises'
import { posix, win32 } from 'node:path'

export function systemVolumeRoot(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (platform === 'win32') {
    const anchor = env.SystemRoot || env.SystemDrive
    if (!anchor) {
      return null
    }
    const root = win32.parse(anchor).root || anchor
    return /^[a-z]:$/i.test(root) ? `${root}\\` : root
  }
  return platform === 'darwin' || platform === 'linux' ? posix.sep : null
}

export async function readVolumeFreeSpaceBytes(root: string): Promise<number | null> {
  try {
    const stats = await statfs(root)
    const bytes = Number(stats.bsize) * Number(stats.bavail)
    return Number.isFinite(bytes) ? Math.max(0, bytes) : null
  } catch {
    return null
  }
}

export function readSystemVolumeFreeSpaceBytes(
  platform: NodeJS.Platform = process.platform
): Promise<number | null> {
  const root = systemVolumeRoot(platform)
  return root === null ? Promise.resolve(null) : readVolumeFreeSpaceBytes(root)
}
