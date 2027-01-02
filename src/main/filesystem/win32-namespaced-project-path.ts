import { realpath } from 'node:fs/promises'
import { win32 } from 'node:path'

const NAMESPACED_UNC = /^[\\/]{2}[?.][\\/]UNC[\\/]/i
const NAMESPACED_DRIVE = /^[\\/]{2}[?.][\\/](?=[a-z]:[\\/])/i

/** `\\?\UNC\wsl.localhost\…` (or `\\.\`, either slash) is stored as `\\wsl.localhost\…`: every WSL path check knows that spelling. */
export function withoutWin32Namespace(path: string): string {
  if (process.platform !== 'win32') {
    return path
  }
  const stripped = path.replace(NAMESPACED_UNC, '\\\\').replace(NAMESPACED_DRIVE, '')
  // Windows leaves a namespaced path's `..` as written; resolve it the way the plain spelling is.
  return stripped === path ? path : win32.normalize(stripped)
}

/** The folder a path with `.` or `..` opens, spelled without them, as search results are. Off Windows `link/..` is the link target's parent, so only the disk can tell. */
export async function withoutDotSegments(path: string): Promise<string> {
  const onWindows = process.platform === 'win32'
  if (!path.split(onWindows ? /[\\/]/ : '/').some((part) => part === '.' || part === '..')) {
    return path
  }
  return onWindows ? win32.normalize(path) : realpath(path).catch(() => path)
}
