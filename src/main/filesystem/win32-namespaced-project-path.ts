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
