import { homedir } from 'node:os'
import { resolve } from 'node:path'

export function isHomeRelativePath(targetPath: string): boolean {
  return targetPath.startsWith('~/') || targetPath.startsWith('~\\')
}

export function expandHomeRelativePath(targetPath: string): string {
  // Strip repeated leading separators so `~//notes.txt` never causes path.resolve to drop homedir().
  const suffix = targetPath.slice(2).replace(/^[\\/]+/, '')
  return resolve(homedir(), suffix)
}

export function expandIfHomeRelativePath(targetPath: string): string {
  return isHomeRelativePath(targetPath) ? expandHomeRelativePath(targetPath) : targetPath
}
